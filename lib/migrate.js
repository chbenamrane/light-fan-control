// Reprise des réglages de l'ancien nom « Light Control » (dossier userData différent).
const fs = require('fs');
const path = require('path');

const OLD_DIRS = ['Light Control', 'light-control'];

// Copie config.json de l'ancien dossier si le nouveau n'en a pas. Ne supprime rien.
// Renvoie la configuration reprise, ou null.
function migrateConfig(appDataDir, userDataDir) {
  const target = path.join(userDataDir, 'config.json');
  if (fs.existsSync(target)) return null;
  for (const name of OLD_DIRS) {
    try {
      const raw = fs.readFileSync(path.join(appDataDir, name, 'config.json'), 'utf8');
      const config = JSON.parse(raw);
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(target, raw);
      return config;
    } catch { /* absent ou illisible : essayer le suivant */ }
  }
  return null;
}

module.exports = { migrateConfig };
