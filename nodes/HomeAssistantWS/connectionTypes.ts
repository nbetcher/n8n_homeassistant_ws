import type { NodeConnectionType } from 'n8n-workflow';

/**
 * The ordinary data connection of a node.
 *
 * n8n-workflow used to export NodeConnectionType as an enum and now exports it as a type only, with
 * the values in NodeConnectionTypes. The value itself has not changed, so it is written out here and
 * the nodes build against either version.
 */
export const MAIN = 'main' as NodeConnectionType;
