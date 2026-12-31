#!/usr/bin/env node
// moved into src/rulecheck, for the release zip carries src alone (S956, gap G18): this runs it and passes it on
const m = require('../src/rulecheck/map_metrics');
if (require.main === module) m.main();
module.exports = m;
