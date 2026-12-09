const MAC = /^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/i;

function normalizeMac(value) {
  if (typeof value !== 'string' || !MAC.test(value.trim())) return '';
  const mac = value.trim().replace(/[:-]/g, '').toUpperCase();
  return mac === '000000000000' || mac === 'FFFFFFFFFFFF' ? '' : mac;
}

function registeredMacs(device) {
  const { veepoo_hardware_id, claimed_hardware_id } = device?.settings || {};
  return [veepoo_hardware_id, claimed_hardware_id].filter(value => value != null);
}

function matchesVeepooDevice(device, authenticatedMac) {
  const registered = registeredMacs(device);
  if (!registered.length) return null;
  const identifier = typeof authenticatedMac === 'string' ? authenticatedMac.trim() : '';
  if (!identifier) return false;
  const mac = normalizeMac(identifier);
  if (mac) return registered.every(value => normalizeMac(value) === mac);
  // Older registrations may contain an opaque identifier. It can be checked
  // after authentication, but cannot be used to identify a scan result.
  return !MAC.test(identifier) && registered.every(value => value === identifier);
}

function advertisedMac(device) {
  const data = device?.advertisData;
  if (!(data instanceof ArrayBuffer)) return '';
  const bytes = new Uint8Array(data);
  const macs = new Set();
  // The bundled Veepoo SDK reads F8 F8 followed by six MAC bytes in reverse order.
  for (let index = 0; index + 7 < bytes.length; index += 1) {
    if (bytes[index] !== 0xf8 || bytes[index + 1] !== 0xf8) continue;
    const mac = Array.from(bytes.slice(index + 2, index + 8)).reverse()
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    macs.add(normalizeMac(mac));
    index += 7;
  }
  return macs.size === 1 ? macs.values().next().value : '';
}

function isVeepooWatch(device) {
  const manufacturer = String(device?.manufacturer || '');
  const model = String(device?.model || '');
  return /veepoo/i.test(manufacturer) || /veepoo|f300/i.test(model);
}

function watchModelFromAdvertisement(name) {
  const text = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return text && text !== '未命名手表' ? text : 'Veepoo';
}

function preferredVeepooDevice(device, scanResults) {
  // The SDK can copy `mac` from a same-name result. iOS deviceId identifies
  // the peripheral on this phone. Neither field is a binding identifier.
  const matches = scanResults.filter(item => item?.deviceId && item.connectable !== false
    && matchesVeepooDevice(device, advertisedMac(item)) === true);
  return matches.length === 1 ? matches[0] : null;
}

module.exports = { preferredVeepooDevice, matchesVeepooDevice, isVeepooWatch, watchModelFromAdvertisement };
