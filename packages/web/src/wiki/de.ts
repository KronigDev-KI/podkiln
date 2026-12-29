export default import.meta.glob<string>('../../../../docs/de/*.md', { eager: true, query: '?raw', import: 'default' });
