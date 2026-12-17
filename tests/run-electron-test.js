const path = require('path');
const { spawnSync } = require('child_process');

const electronPath = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const result = spawnSync(electronPath, [path.join(__dirname, process.argv[2] || 'master-slave-smoke.js')], {
    env,
    stdio: 'inherit'
});

if (result.error) throw result.error;
process.exit(result.status === null ? 1 : result.status);
