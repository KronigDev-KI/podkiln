/** Order and groups of the wiki. Every page is a file in docs/en and docs/de, titles are in the texts. */
export const WIKI = {
  basics: ['start', 'dashboard'],
  use: ['templates', 'models', 'pods', 'volumes', 'images', 'apps', 'memory', 'settings'],
  develop: ['api'],
  run: ['install', 'updates', 'https', 'security', 'troubleshooting'],
} as const;
export type WikiGroup = keyof typeof WIKI;
export type WikiPage = (typeof WIKI)[WikiGroup][number];
export const WIKI_PAGES: WikiPage[] = Object.values(WIKI).flat();
export const isWikiPage = (name: string): name is WikiPage => (WIKI_PAGES as string[]).includes(name);
