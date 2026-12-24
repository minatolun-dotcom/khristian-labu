// Rate-limit identity helpers.
//
// IPv6 addresses differ in the low 64 interface bits inside one subscriber's
// routed /64. Limits key on the /64 prefix so rotating source addresses inside
// it does not create a fresh bucket for every request.
function normalizeIPv4(ip) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!match) return '';
  const parts = match.slice(1).map(Number);
  if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return '';
  return parts.join('.');
}

function parseIPv6Groups(value) {
  let input = String(value || '').trim().toLowerCase();
  const zone = input.indexOf('%');
  if (zone !== -1) input = input.slice(0, zone);
  if (!input.includes(':')) return null;

  const lastColon = input.lastIndexOf(':');
  const tail = input.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = normalizeIPv4(tail);
    if (!v4) return null;
    const parts = v4.split('.').map(Number);
    const high = (parts[0] << 8) | parts[1];
    const low = (parts[2] << 8) | parts[3];
    input = input.slice(0, lastColon + 1) + high.toString(16) + ':' + low.toString(16);
  }

  const halves = input.split('::');
  if (halves.length > 2) return null;
  const parsePart = part => {
    if (!part) return [];
    const groups = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const fill = 8 - left.length - right.length;
  if (fill < 1) return null;
  return [...left, ...Array(fill).fill(0), ...right];
}

export function networkForIp(raw) {
  const ip = String(raw || '').trim();
  const v4 = normalizeIPv4(ip);
  if (v4) return v4;
  const groups = parseIPv6Groups(ip);
  if (!groups) return ip.slice(0, 64) || 'unknown';
  if (groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.');
  }
  return groups.slice(0, 4).map(group => group.toString(16)).join(':') + '::/64';
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

export function clientNetwork(request) {
  return networkForIp(clientIp(request));
}
