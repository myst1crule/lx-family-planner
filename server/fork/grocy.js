// Two-way sync between LX's shopping list and a Grocy shopping list
// (https://grocy.info). Uses a Grocy API key (Grocy → Manage API keys).
//
// Free-text items (Grocy's "note") and product items both sync. When LX adds
// an item whose name matches a Grocy product, it is added as that product, so
// Grocy's "purchased → add to stock" keeps working.
import { deleteIntegration, getIntegration, listRecords, saveIntegration } from '../database.js';
import { forkError } from './messages.js';
import { assertWebhookTarget, jsonRequest, normalizeHttpUrl, RemoteApiError } from './net.js';
import { cleanQuantity, itemLabel, normalizedName, parseItemLabel } from './shoppingMirror.js';
import { recipesUsing } from './recipeMatch.js';
import { createShoppingMirrorService } from './shoppingMirrorService.js';

export const GROCY_PROVIDER = 'fork-grocy';
const USE_SOON_DAYS = 5;
const USE_SOON_CACHE_MS = 10 * 60_000;
// Grocy's date for "never expires".
const NEVER_EXPIRES = '2999-12-31';

/** Grocy's /stock/volatile answer as one list, the most urgent first. */
export function useSoonItems(volatile) {
  const byProduct = new Map();
  for (const key of ['expired_products', 'overdue_products', 'due_products', 'expiring_products']) {
    for (const entry of Array.isArray(volatile?.[key]) ? volatile[key] : []) {
      const id = String(entry.product_id || entry.product?.id || '');
      const date = String(entry.best_before_date || '').slice(0, 10);
      const name = String(entry.product?.name || '').trim();
      if (!id || !name || byProduct.has(id)) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= NEVER_EXPIRES) continue;
      byProduct.set(id, { id, name, date, amount: formatAmount(entry.amount) });
    }
  }
  return [...byProduct.values()].sort(
    (left, right) => left.date.localeCompare(right.date) || left.name.localeCompare(right.name)
  );
}

/** "2", "2x", "2,5" -> 2 / 2 / 2.5 ; anything else -> null */
export function plainAmount(quantity) {
  const match = /^(\d+(?:[.,]\d+)?)\s*(?:x|×)?$/i.exec(String(quantity || '').trim());
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  return value > 0 ? value : null;
}

function formatAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '';
  return String(Math.round(number * 1000) / 1000);
}

export function grocyBaseUrl(value) {
  const url = normalizeHttpUrl(value);
  if (!url) return null;
  // People paste the address of any Grocy page; keep the installation root.
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/(api|shoppinglist|stockoverview|login)(\/.*)?$/i, '');
  return `${url.origin}${path}`;
}

export function createGrocyClient({ baseUrl, apiKey }, fetchImpl) {
  const call = async (path, { method = 'GET', body } = {}) => {
    await assertWebhookTarget(new URL(baseUrl));
    return jsonRequest(`${baseUrl}/api${path}`, {
      method,
      body,
      headers: { 'GROCY-API-KEY': apiKey },
      timeoutMs: 15_000,
      fetchImpl
    });
  };
  return {
    systemInfo: () => call('/system/info'),
    lists: async () => (await call('/objects/shopping_lists')) || [],
    products: async () => (await call('/objects/products')) || [],
    items: async listId =>
      ((await call('/objects/shopping_list')) || []).filter(
        item => Number(item.shopping_list_id || 1) === Number(listId)
      ),
    volatile: days => call(`/stock/volatile?due_soon_days=${days}`),
    add: body => call('/objects/shopping_list', { method: 'POST', body }),
    update: (id, body) => call(`/objects/shopping_list/${encodeURIComponent(id)}`, { method: 'PUT', body }),
    remove: id => call(`/objects/shopping_list/${encodeURIComponent(id)}`, { method: 'DELETE' })
  };
}

/** Maps a Grocy shopping list to the shopping mirror's adapter. */
export function grocyAdapter(client, { listId, linkProducts = true }) {
  let products = null;
  const productList = async () => {
    if (!products) products = await client.products();
    return products;
  };
  const productById = async id => (await productList()).find(product => String(product.id) === String(id));

  // Product items: amount and note together are the LX quantity.
  // Note items: the note is "Name (quantity)", or the amount is the quantity.
  const read = async item => {
    const done = Number(item.done || 0) === 1;
    const amount = Number(item.amount || 0);
    if (item.product_id) {
      const product = await productById(item.product_id);
      const quantity = [amount && amount !== 1 ? formatAmount(amount) : '', String(item.note || '').trim()]
        .filter(Boolean)
        .join(' ');
      return {
        id: String(item.id),
        name: product?.name || String(item.note || '').trim() || `#${item.product_id}`,
        quantity: cleanQuantity(quantity),
        done,
        productId: String(item.product_id)
      };
    }
    const parsed = parseItemLabel(item.note);
    return {
      id: String(item.id),
      name: parsed.name,
      quantity: parsed.quantity || (amount && amount !== 1 ? formatAmount(amount) : ''),
      done
    };
  };

  const amountAndNote = (next, productItem) => {
    const amount = plainAmount(next.quantity);
    if (productItem) return { amount: amount || 1, note: amount ? '' : cleanQuantity(next.quantity) };
    return amount
      ? { amount, note: next.name }
      : { amount: 1, note: itemLabel(next.name, next.quantity) };
  };

  return {
    async list() {
      const items = await client.items(listId);
      return Promise.all(items.map(read));
    },
    async add(next) {
      const product = linkProducts
        ? (await productList()).find(entry => normalizedName(entry.name) === normalizedName(next.name))
        : null;
      const created = await client.add({
        shopping_list_id: Number(listId),
        ...(product ? { product_id: Number(product.id) } : {}),
        ...amountAndNote(next, Boolean(product)),
        done: 0
      });
      return created?.created_object_id ? String(created.created_object_id) : null;
    },
    async update(id, next, previous) {
      await client.update(id, {
        ...amountAndNote(next, Boolean(previous?.productId)),
        done: next.done ? 1 : 0
      });
    },
    async remove(id) {
      try {
        await client.remove(id);
      } catch (error) {
        // Already gone in Grocy.
        if (!(error instanceof RemoteApiError) || error.remoteStatus !== 404) throw error;
      }
    }
  };
}

function grocyFailure(error) {
  if (error?.statusCode) return error;
  if (error instanceof RemoteApiError) {
    if (error.remoteStatus === 401) return forkError('grocyRejected', 401);
    return forkError('grocyUnavailable', 502);
  }
  if (error?.code === 'PINNED_TARGET_BLOCKED') return forkError('grocyAddressBlocked', 400);
  return forkError('grocyUnavailable', 502);
}

export function createGrocySync({ encryptJson, decryptJson, publishFamilyChange, fetchImpl }) {
  function clientFor(entry) {
    const { apiKey } = decryptJson(entry.secretEncrypted);
    return createGrocyClient({ baseUrl: entry.config.baseUrl, apiKey }, fetchImpl);
  }

  const service = createShoppingMirrorService({
    provider: GROCY_PROVIDER,
    origin: 'grocy',
    idPrefix: 'shopping-grocy',
    label: 'Grocy',
    notConnectedKey: 'grocyNotConnected',
    publishFamilyChange,
    async prepare(_familyId, entry) {
      const config = entry.config || {};
      return {
        adapter: grocyAdapter(clientFor(entry), {
          listId: config.shoppingListId || 1,
          linkProducts: config.linkProducts !== false
        }),
        removeTicked: Boolean(config.removeTicked)
      };
    }
  });

  function status(familyId) {
    const entry = service.integration(familyId);
    const config = entry?.config || null;
    return {
      connected: Boolean(entry),
      baseUrl: config?.baseUrl || '',
      grocyVersion: config?.grocyVersion || '',
      enabled: Boolean(config?.enabled),
      shoppingListId: config?.shoppingListId || 1,
      shoppingListName: config?.shoppingListName || '',
      linkProducts: config ? config.linkProducts !== false : true,
      removeTicked: Boolean(config?.removeTicked),
      ...service.runStatus(familyId)
    };
  }

  async function publicLists(client) {
    const lists = await client.lists();
    return (lists.length ? lists : [{ id: 1, name: 'Shopping list' }]).map(list => ({
      id: Number(list.id),
      name: list.name || `#${list.id}`
    }));
  }

  async function connect(familyId, input = {}) {
    const baseUrl = grocyBaseUrl(input.url);
    if (!baseUrl) throw forkError('grocyUrlInvalid', 400);
    const apiKey = String(input.apiKey || '').trim();
    if (!apiKey) throw forkError('grocyKeyRequired', 400);
    const client = createGrocyClient({ baseUrl, apiKey }, fetchImpl);
    let info;
    let lists;
    try {
      info = await client.systemInfo();
      lists = await publicLists(client);
    } catch (error) {
      throw grocyFailure(error);
    }
    const previous = service.integration(familyId)?.config || {};
    if (previous.baseUrl && previous.baseUrl !== baseUrl) {
      deleteIntegration(familyId, GROCY_PROVIDER);
      service.forget(familyId);
    }
    saveIntegration(
      familyId,
      GROCY_PROVIDER,
      {
        enabled: false,
        shoppingListId: lists[0]?.id || 1,
        shoppingListName: lists[0]?.name || '',
        linkProducts: true,
        removeTicked: false,
        ...(previous.baseUrl === baseUrl ? previous : {}),
        baseUrl,
        grocyVersion: String(info?.grocy_version?.Version || '')
      },
      encryptJson({ apiKey })
    );
    return { status: status(familyId), lists };
  }

  async function lists(familyId) {
    const entry = service.integration(familyId);
    if (!entry) throw forkError('grocyNotConnected', 404);
    try {
      return await publicLists(clientFor(entry));
    } catch (error) {
      throw grocyFailure(error);
    }
  }

  async function configure(familyId, input = {}) {
    const entry = service.integration(familyId);
    if (!entry) throw forkError('grocyNotConnected', 404);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(entry.config.enabled);
    if (enabled && getIntegration(familyId, 'bring')) throw forkError('shoppingBringConflict', 409);
    const config = { ...entry.config, enabled };
    if (input.shoppingListId !== undefined) {
      const available = await lists(familyId);
      const chosen = available.find(list => list.id === Number(input.shoppingListId));
      if (!chosen) throw forkError('grocyListMissing', 404);
      if (chosen.id !== Number(config.shoppingListId)) {
        // A different list: forget the old links, then link by name.
        deleteIntegration(familyId, GROCY_PROVIDER);
        service.forget(familyId);
      }
      config.shoppingListId = chosen.id;
      config.shoppingListName = chosen.name;
    }
    if (typeof input.linkProducts === 'boolean') config.linkProducts = input.linkProducts;
    if (typeof input.removeTicked === 'boolean') config.removeTicked = input.removeTicked;
    saveIntegration(familyId, GROCY_PROVIDER, config, entry.secretEncrypted);
    return status(familyId);
  }

  async function syncFamily(familyId) {
    try {
      return await service.syncFamily(familyId);
    } catch (error) {
      throw grocyFailure(error);
    }
  }

  // What should be eaten soon, for the dashboards. Cached, because every device
  // of the family asks for it.
  const useSoonCache = new Map();

  async function useSoon(familyId, now = Date.now()) {
    const entry = service.integration(familyId);
    if (!entry) return { connected: false, items: [] };
    let cached = useSoonCache.get(familyId);
    if (!cached || cached.baseUrl !== entry.config.baseUrl || now - cached.at > USE_SOON_CACHE_MS) {
      try {
        cached = {
          at: now,
          baseUrl: entry.config.baseUrl,
          items: useSoonItems(await clientFor(entry).volatile(USE_SOON_DAYS))
        };
      } catch (error) {
        throw grocyFailure(error);
      }
      useSoonCache.set(familyId, cached);
    }
    const recipes = listRecords(familyId, 'savedRecipes');
    return {
      connected: true,
      items: cached.items.map(item => ({ ...item, recipes: recipesUsing(item.name, recipes) }))
    };
  }

  function disconnect(familyId) {
    useSoonCache.delete(familyId);
    deleteIntegration(familyId, GROCY_PROVIDER);
    service.forget(familyId);
    return status(familyId);
  }

  return {
    status,
    connect,
    lists,
    configure,
    disconnect,
    syncFamily,
    useSoon,
    handleRecordChange: service.handleRecordChange,
    sweep: service.sweep,
    stop: service.stop
  };
}

export function registerGrocyRoutes(app, { requireAuth, requireAdult, grocy }) {
  const handle = work => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        grocy: grocy.status(req.session.familyId)
      });
    }
  };
  app.get('/api/fork/grocy', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, grocy: grocy.status(req.session.familyId) });
  });
  app.get('/api/fork/grocy/use-soon', requireAuth, async (req, res) => {
    try {
      res.json({ success: true, ...(await grocy.useSoon(req.session.familyId)) });
    } catch (error) {
      res.status(error.statusCode || 502).json({ success: false, connected: true, error: error.message });
    }
  });
  app.post('/api/fork/grocy/connect', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await grocy.connect(req.session.familyId, req.body || {});
    res.json({ success: true, grocy: result.status, lists: result.lists });
  }));
  app.get('/api/fork/grocy/lists', requireAuth, requireAdult, handle(async (req, res) => {
    res.json({ success: true, lists: await grocy.lists(req.session.familyId) });
  }));
  app.put('/api/fork/grocy', requireAuth, requireAdult, handle(async (req, res) => {
    const status = await grocy.configure(req.session.familyId, req.body || {});
    const stats = status.enabled ? await grocy.syncFamily(req.session.familyId) : null;
    res.json({ success: true, grocy: grocy.status(req.session.familyId), stats });
  }));
  app.post('/api/fork/grocy/sync', requireAuth, requireAdult, handle(async (req, res) => {
    const stats = await grocy.syncFamily(req.session.familyId);
    res.json({ success: true, grocy: grocy.status(req.session.familyId), stats });
  }));
  app.delete('/api/fork/grocy', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, grocy: grocy.disconnect(req.session.familyId) });
  });
}
