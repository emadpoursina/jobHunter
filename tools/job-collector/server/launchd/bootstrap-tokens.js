#!/usr/bin/env bun
// Create the per-agent token file once under JOBHUNTER_DATA_DIR. Existing files
// are left intact (chmod 0600 only). Token values are never printed.
import { bootstrapAgentTokens } from '../agent-tokens.js';

const result = bootstrapAgentTokens();

console.log(`${result.created ? 'Created' : 'Found existing'} agent token file:`);
console.log(`  ${result.path}`);
console.log(`  keys: ${result.keys.join(', ')}`);
console.log('Read the file locally to register a client; values are never printed here.');
