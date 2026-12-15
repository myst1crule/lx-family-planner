// Server messages for the fork's routes. Kept separate from upstream's
// server/locales/*.json so upstream merges never conflict on them.
const MESSAGES = {
  en: {
    adultRequired: 'Only an adult profile can change this setting.',
    tokenNameRequired: 'Give the token a name so you can recognise it later.',
    tokenScopeInvalid: 'The token scope must be "read" or "write".',
    tokenMemberInvalid: 'Choose an existing profile for the token.',
    tokenNotFound: 'This token does not exist.',
    tokenForbiddenPath: 'API tokens cannot use this part of LX Family.',
    tokenReadOnly: 'This API token is read-only.',
    webhookUrlInvalid: 'Enter a complete http:// or https:// address for the webhook.',
    webhookTargetBlocked: 'This webhook address points to a blocked network address.',
    webhookNotFound: 'This webhook does not exist.',
    webhookLimit: 'A family can have at most 10 webhooks.',
    homeAssistantMissing: 'Connect Home Assistant first (Parent Hub → Home Assistant).',
    todoistTokenRequired: 'Paste your Todoist API token.',
    todoistNotConnected: 'Todoist is not connected.',
    todoistRejected: 'Todoist rejected the API token.',
    todoistUnavailable: 'Todoist could not be reached. Please try again later.',
    todoistBringConflict: 'Shopping sync with Todoist is unavailable while Bring! manages the shopping list.',
    todoistTasksProject: 'LX Family – Tasks',
    todoistShoppingProject: 'LX Family – Shopping',
    googleNotConnected: 'Google Calendar is not connected.',
    googleClientRequired: 'Enter the OAuth client ID and client secret from Google Cloud.',
    googleServiceAccountInvalid: 'The service account key must be the JSON file downloaded from Google Cloud.',
    googleStateInvalid: 'The Google sign-in link has expired. Start the connection again.',
    googleCodeMissing: 'The pasted address does not contain a Google authorisation code.',
    googleRejected: 'Google rejected the request. Check the credentials and calendar sharing.',
    googleUnavailable: 'Google Calendar could not be reached. Please try again later.',
    googleNoRefreshToken: 'Google did not return a refresh token. Remove LX Family from your Google account permissions and connect again.',
    googleCalendarRequired: 'Choose at least one calendar.',
    notifyTitleRequired: 'A notification needs a title.',
    syncAlreadyRunning: 'A sync is already running.',
    tabletUnlockWrong: 'That is not a parent PIN or the family password.',
    tabletUnlockLocked: 'Too many wrong attempts. Please wait a minute.',
    shoppingBringConflict: 'Shopping list sync is unavailable while Bring! manages the shopping list. Disconnect Bring! first.',
    haTodoNotSetUp: 'Choose a Home Assistant to-do list first.',
    haTodoEntityRequired: 'Choose a Home Assistant to-do list (an entity starting with "todo.").',
    haTodoEntityMissing: 'Home Assistant has no to-do list with this name. Check that the integration providing it is running.',
    grocyNotConnected: 'Grocy is not connected.',
    grocyUrlInvalid: 'Enter the full address of your Grocy, for example http://192.168.1.20:9283.',
    grocyKeyRequired: 'Paste a Grocy API key (Grocy → Manage API keys).',
    grocyRejected: 'Grocy rejected the API key.',
    grocyUnavailable: 'Grocy could not be reached at this address. Check the address and that Grocy is running.',
    grocyAddressBlocked: 'This address is not allowed for Grocy.',
    grocyListMissing: 'This Grocy shopping list does not exist.'
  },
  de: {
    adultRequired: 'Nur ein Erwachsenenprofil kann diese Einstellung ändern.',
    tokenNameRequired: 'Gib dem Token einen Namen, damit du es später wiedererkennst.',
    tokenScopeInvalid: 'Der Token-Umfang muss „read“ oder „write“ sein.',
    tokenMemberInvalid: 'Wähle ein vorhandenes Profil für das Token.',
    tokenNotFound: 'Dieses Token gibt es nicht.',
    tokenForbiddenPath: 'API-Tokens dürfen diesen Bereich von LX Family nicht verwenden.',
    tokenReadOnly: 'Dieses API-Token darf nur lesen.',
    webhookUrlInvalid: 'Gib eine vollständige http://- oder https://-Adresse für den Webhook ein.',
    webhookTargetBlocked: 'Diese Webhook-Adresse zeigt auf eine gesperrte Netzwerkadresse.',
    webhookNotFound: 'Diesen Webhook gibt es nicht.',
    webhookLimit: 'Eine Familie kann höchstens 10 Webhooks anlegen.',
    homeAssistantMissing: 'Verbinde zuerst Home Assistant (Elternzentrale → Home Assistant).',
    todoistTokenRequired: 'Füge dein Todoist-API-Token ein.',
    todoistNotConnected: 'Todoist ist nicht verbunden.',
    todoistRejected: 'Todoist hat das API-Token abgelehnt.',
    todoistUnavailable: 'Todoist ist gerade nicht erreichbar. Bitte später erneut versuchen.',
    todoistBringConflict: 'Der Einkaufslisten-Abgleich mit Todoist ist nicht verfügbar, solange Bring! die Einkaufsliste verwaltet.',
    todoistTasksProject: 'LX Family – Aufgaben',
    todoistShoppingProject: 'LX Family – Einkauf',
    googleNotConnected: 'Google Kalender ist nicht verbunden.',
    googleClientRequired: 'Gib die OAuth-Client-ID und das Client-Secret aus Google Cloud ein.',
    googleServiceAccountInvalid: 'Der Dienstkonto-Schlüssel muss die aus Google Cloud heruntergeladene JSON-Datei sein.',
    googleStateInvalid: 'Der Google-Anmeldelink ist abgelaufen. Starte die Verbindung erneut.',
    googleCodeMissing: 'Die eingefügte Adresse enthält keinen Google-Autorisierungscode.',
    googleRejected: 'Google hat die Anfrage abgelehnt. Prüfe Zugangsdaten und Kalenderfreigabe.',
    googleUnavailable: 'Google Kalender ist gerade nicht erreichbar. Bitte später erneut versuchen.',
    googleNoRefreshToken: 'Google hat kein Aktualisierungstoken geliefert. Entferne LX Family in deinen Google-Kontoberechtigungen und verbinde neu.',
    googleCalendarRequired: 'Wähle mindestens einen Kalender aus.',
    notifyTitleRequired: 'Eine Benachrichtigung braucht einen Titel.',
    syncAlreadyRunning: 'Es läuft bereits ein Abgleich.',
    tabletUnlockWrong: 'Das ist weder eine Eltern-PIN noch das Familienpasswort.',
    tabletUnlockLocked: 'Zu viele falsche Versuche. Bitte eine Minute warten.',
    shoppingBringConflict: 'Der Einkaufslisten-Abgleich ist nicht verfügbar, solange Bring! die Einkaufsliste verwaltet. Trenne zuerst Bring!.',
    haTodoNotSetUp: 'Wähle zuerst eine To-do-Liste aus Home Assistant.',
    haTodoEntityRequired: 'Wähle eine To-do-Liste aus Home Assistant (eine Entität, die mit „todo.“ beginnt).',
    haTodoEntityMissing: 'Home Assistant hat keine To-do-Liste mit diesem Namen. Prüfe, ob die Integration dahinter läuft.',
    grocyNotConnected: 'Grocy ist nicht verbunden.',
    grocyUrlInvalid: 'Gib die vollständige Adresse deines Grocy ein, zum Beispiel http://192.168.1.20:9283.',
    grocyKeyRequired: 'Füge einen Grocy-API-Schlüssel ein (Grocy → API-Schlüssel verwalten).',
    grocyRejected: 'Grocy hat den API-Schlüssel abgelehnt.',
    grocyUnavailable: 'Grocy ist unter dieser Adresse nicht erreichbar. Prüfe die Adresse und ob Grocy läuft.',
    grocyAddressBlocked: 'Diese Adresse ist für Grocy nicht erlaubt.',
    grocyListMissing: 'Diese Grocy-Einkaufsliste gibt es nicht.'
  }
};

export function forkMessage(key, language = process.env.APP_LANGUAGE) {
  const code = String(language || 'de').slice(0, 2).toLowerCase();
  return (MESSAGES[code] || MESSAGES.en)[key] || MESSAGES.en[key] || key;
}

export function forkError(key, statusCode = 400, extra = {}) {
  const error = new Error(forkMessage(key));
  error.statusCode = statusCode;
  Object.assign(error, extra);
  return error;
}
