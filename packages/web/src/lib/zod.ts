import { config } from 'zod';

// Zod would build its checks with `new Function`, which the server's content policy forbids.
// Has to be imported before any schema is defined.
config({ jitless: true });
