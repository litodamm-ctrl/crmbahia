const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const required = ['index.html', 'styles.css', 'core.js', 'app.js', 'access.js', 'professional.js', 'transport.js', 'supabase-config.js', 'whatsapp.js', 'email-template.js', 'email-marketing.js', 'multichat.js', 'inbox.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
for (const name of required) assert.ok(fs.existsSync(path.join(root, 'public', name)), 'Falta public/' + name);

const html = read('public/index.html');
assert.match(html, /supabase-config\.js/);
assert.match(html, /whatsapp\.js/);
assert.ok(!html.includes('0285'), 'El PIN antiguo no debe publicarse.');

const config = read('netlify.toml');
assert.match(config, /publish\s*=\s*"public"/);

// Nunca publicar claves privadas
for (const dir of ['public', path.join('netlify', 'functions'), 'gateway']) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) continue;
  for (const file of fs.readdirSync(full)) {
    const p = path.join(full, file);
    if (!fs.statSync(p).isFile() || /\.(png|ico)$/.test(file)) continue;
    const text = fs.readFileSync(p, 'utf8');
    assert.ok(!/sb_secret_|service_role_key\s*[:=]\s*['"]e?y/i.test(text), 'Clave privada detectada en ' + dir + '/' + file);
  }
}
console.log('Verificado: app pública completa, sin PIN antiguo ni claves privadas.');
