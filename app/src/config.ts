/** Public address of the project site: it hosts the installers and the guide. */
export const SITE = ((import.meta.env.VITE_SITE_URL as string | undefined) ?? 'https://aedo.fyi').replace(/\/$/, '');
/** Which beta this is, if it is one: another app and another server, next to the usual ones. It announces no versions. */
export const BETA = Number(import.meta.env.VITE_BETA ?? 0);
/** Where the code is: the licence asks every copy of Aedo to say it. */
export const SOURCE = 'https://github.com/Ismatse6/aedo';
export const SUPPORT = 'https://github.com/sponsors/Ismatse6';
/** The part of the guide about what leaves the device. */
export const privacy = (lang: string) => `${SITE}/${lang === 'es' ? 'es/guia/#privacidad' : 'guide/#privacy'}`;
const RELEASE = `https://github.com/Ismatse6/aedo/releases/download/beta-${BETA}`;
export const APK = BETA ? `${RELEASE}/aedo-beta.apk` : `${SITE}/dl/aedo.apk`;
/** How Android knows this app when a page wants to open it. */
export const INTENT = BETA ? 'scheme=aedobeta;package=app.aedo.beta' : 'scheme=aedo;package=app.aedo.voz';
export const PORT = BETA ? 7334 : 7333;
export const INSTALL = {
  unix: `curl -fsSL ${BETA ? RELEASE : SITE}/install.sh | sh`,
  windows: `irm ${BETA ? RELEASE : SITE}/install.ps1 | iex`,
};
