/** Public address of the project site: it hosts the installers and the guide. */
export const SITE = ((import.meta.env.VITE_SITE_URL as string | undefined) ?? 'https://aedo.fyi').replace(/\/$/, '');
/** Where the code is: the licence asks every copy of Aedo to say it. */
export const SOURCE = 'https://github.com/Ismatse6/aedo';
export const SUPPORT = 'https://github.com/sponsors/Ismatse6';
/** The part of the guide about what leaves the device. */
export const privacy = (lang: string) => `${SITE}/${lang === 'es' ? 'es/guia/#privacidad' : 'guide/#privacy'}`;
export const APK = `${SITE}/dl/aedo.apk`;
export const PORT = 7333;
export const INSTALL = {
  unix: `curl -fsSL ${SITE}/install.sh | sh`,
  windows: `irm ${SITE}/install.ps1 | iex`,
};
