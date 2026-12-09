// Builds ../runtime (Java) with Maven and copies the jar into the extension (runtime/mobile-agent-runtime.jar).
const path = require('path'); const fs = require('fs'); const os = require('os');
const doctor = require('../src/env/doctor');
(async () => {
  const runtime = path.join(__dirname, '..', '..', 'runtime');
  if (!fs.existsSync(runtime)) { console.log('runtime sources not found; keeping the existing jar'); return; }
  const mvn = doctor.which('mvn') || doctor.findManagedMaven(path.join(os.homedir(), 'MobileAutomationAgent', 'tools'));
  const java = (await doctor.findJavas())[0];
  if (!mvn || !java) { console.log('Maven/Java not found; keeping the existing jar'); return; }
  const r = await doctor.run(mvn, ['-B', '-q', 'package'], { cwd: runtime, timeout: 600000, env: doctor.javaEnv(java.bin) });
  if (!r.ok) { console.error(r.out.slice(-3000)); process.exit(1); }
  const jar = fs.readdirSync(path.join(runtime, 'target')).find((f) => /^mobile-agent-runtime-.*\.jar$/.test(f));
  fs.mkdirSync(path.join(__dirname, '..', 'runtime'), { recursive: true });
  fs.copyFileSync(path.join(runtime, 'target', jar), path.join(__dirname, '..', 'runtime', 'mobile-agent-runtime.jar'));
  console.log('runtime jar built (Java tests passed) and copied');
})();
