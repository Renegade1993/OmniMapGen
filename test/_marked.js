/**
 * Preloaded into a generator the tests spawn (_vcmi.js genEnv): adds the lobby's mark "--settingsVersion 2", so that every number a test gives is law, one equal
 * to an old default too (src/main/leverStates.js oldDefaults). A test about the old numbers themselves asks for none of it (old-defaults.test.js).
 */
'use strict';

if (/[\\/]generate-cli\.js$/.test(process.argv[1] || '') && !process.argv.includes('--settingsVersion')) process.argv.push('--settingsVersion', '2');
