import { initializeApp, getApps } from "firebase/app";
import { getMessaging, getToken, deleteToken } from "firebase/messaging";
const messaging = (config) =>
  getMessaging(getApps()[0] || initializeApp(config.firebase));
export async function register(config) {
  const serviceWorkerRegistration = await navigator.serviceWorker.ready;
  return getToken(messaging(config), {
    serviceWorkerRegistration,
    vapidKey: config.vapidKey,
  });
}
export async function unregister(config) {
  await deleteToken(messaging(config));
}
