const { sha256 } = require('./miniAuth');
const { serializePatientSelfSnapshot } = require('../shared/contracts');

function patientSelfSnapshotDigest(evidence) {
  const encoded = unescape(encodeURIComponent(serializePatientSelfSnapshot(evidence)));
  const bytes = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i += 1) bytes[i] = encoded.charCodeAt(i);
  return Array.from(sha256(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

module.exports = { patientSelfSnapshotDigest };
