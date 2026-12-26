// What a login page belongs to. Used for names, icons, and offering a login you already use on the same kind of device.
globalThis.sesameKinds ??= (() => {
  const LIST = [
    ['yealink', 'Yealink phone', /yealink/i],
    ['brother', 'Brother device', /^\s*brother|brother industries/i],
    ['grandstream', 'Grandstream', /grandstream/i],
    ['polycom', 'Poly phone', /polycom|poly (trio|vvx|edge)/i],
    ['hp', 'HP printer', /hp (laserjet|officejet|color|pagewide|designjet|scanjet)|hewlett.packard/i],
    ['canon', 'Canon device', /canon|remote ui/i],
    ['epson', 'Epson device', /epson/i],
    ['ricoh', 'Ricoh device', /ricoh|web image monitor/i],
    ['kyocera', 'Kyocera device', /kyocera|command center rx/i],
    ['konica', 'Konica Minolta', /konica|bizhub/i],
    ['xerox', 'Xerox device', /xerox|centreware/i],
    ['lexmark', 'Lexmark device', /lexmark/i],
    ['unifi', 'UniFi', /unifi|ubiquiti/i],
    ['cisco', 'Cisco', /cisco|meraki/i],
    ['fortinet', 'Fortinet', /forti(gate|net|os)/i],
    ['sonicwall', 'SonicWall', /sonicwall/i],
    ['synology', 'Synology', /synology|diskstation/i],
    ['qnap', 'QNAP', /qnap/i],
    ['idrac', 'Dell iDRAC', /idrac/i],
    ['ilo', 'HPE iLO', /\bilo ?\d?\b/i],
    ['vmware', 'VMware', /vmware|esxi|vsphere/i],
    ['apc', 'APC UPS', /\bapc\b|network management card/i],
    ['axis', 'Axis camera', /axis (communications|network camera)/i],
  ];
  const PHONES = /yealink|grandstream|polycom/, PRINTERS = /brother|hp|canon|epson|ricoh|kyocera|konica|xerox|lexmark/;
  return {
    LIST,
    label: (kind) => LIST.find(([k]) => k === kind)?.[1] ?? '',
    shape: (kind) => (PHONES.test(kind) ? 'phone' : PRINTERS.test(kind) ? 'printer' : kind ? 'box' : 'web'),
    /** The title decides first, a brand in the page text only when it is a small page such as a device's. */
    detect(title, text) {
      const small = (text ?? '').length < 4000 ? text : '';
      return (LIST.find(([, , rx]) => rx.test(title)) ?? LIST.find(([, , rx]) => rx.test(small)))?.[0] ?? '';
    },
    isLocal(host) {
      const h = host.replace(/^\[|\]$/g, '');
      if (/^(10|127|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\.\d/.test(h) && /^[\d.]+$/.test(h)) return true;
      return !/[.:]/.test(h) || /\.(local|lan|internal|home|corp|intranet)$/i.test(h) || /^f[cd][0-9a-f]{2}:/i.test(h);
    },
  };
})();
