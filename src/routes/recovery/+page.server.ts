import { currentPrinter } from '#lib/server/printer-page.js';
import { Operator } from '#lib/server/scopes.js';

export const load = Operator.handler(() => currentPrinter);
