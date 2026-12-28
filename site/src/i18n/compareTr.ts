import type { compareEn } from './compareEn';

export const compareTr: Record<keyof typeof compareEn, string> = {
  'nav.compare': 'Karşılaştırma',
  'cmp.title': 'PAR, JASSUB ve libass',
  'cmp.lead': 'Her biri nedir, indirmesi ve açılması ne kadar sürer, PAR libass\'tan ne kadar uzak. Yalnız ölçülmüş sayılar.',
  'cmp.th.dimension': 'Ölçüt',
  'cmp.th.par': 'PAR',
  'cmp.th.jassub': 'JASSUB',
  'cmp.th.libass': 'libass',
  'cmp.th.par_badge': 'TypeScript',
  'cmp.th.jassub_badge': 'WASM\'da libass',
  'cmp.th.libass_badge': 'Referans',

  'cmp.row.arch': 'Nedir',
  'cmp.par.arch': 'TypeScript: satırlar için DOM, SVG ve CSS; ağır efektler için Worker\'larda üretilen tuval sprite\'ları',
  'cmp.jassub.arch': 'WebAssembly\'ye derlenmiş libass, Worker\'dan WebGL ile çizer',
  'cmp.libass.arch': 'Masaüstü oynatıcıların içindeki C kütüphanesi (mpv, VLC, Aegisub)',

  'cmp.row.size': 'İndirme (gzip)',
  'cmp.par.size': '72 kB (par.global.js 0.3.12), başka dosya yok',
  'cmp.jassub.size': '≈ 660 kB (618 kB\'ı WASM) + 146 kB varsayılan yazı tipi (jassub 2.5.41)',
  'cmp.libass.size': 'Oynatıcının parçası',

  'cmp.row.startup': 'Oluşturmadan ilk kareye',
  'cmp.par.startup': '≈ 86 ms (5 ölçümün ortancası)',
  'cmp.jassub.startup': '≈ 190 ms (5 ölçümün ortancası)',
  'cmp.libass.startup': 'Ölçülmedi',

  'cmp.row.render': 'Yazı nasıl çizilir',
  'cmp.par.render': 'Tarayıcı yazısı (DOM / SVG) ve cihaz çözünürlüğünde tuval sprite\'ları',
  'cmp.jassub.render': 'Çizim boyutunda libass bitmap\'leri, WebGL ile birleştirilir',
  'cmp.libass.render': 'Oynatıcının karıştırdığı libass bitmap\'leri',

  'cmp.row.parity': 'libass\'tan fark',
  'cmp.par.parity': 'Yomi no Tsugai 15\'te ortalama 1,8 / 255 (opening) ve 2,8 / 255 (ending)',
  'cmp.jassub.parity': 'Yok: kendisi libass',
  'cmp.libass.parity': 'Referans',

  'cmp.method': '2026-12-28\'de ölçüldü. Boyut: yayınlanan dosyaların gzip -9 boyutu. Açılış: yerel dosyalar, 286 satırlık örnek betik, 4 işlemci çekirdekli başsız Chromium, yazılımla çizim, her ölçümde yeni tarayıcı. libass farkı: T4 ekran kartında Chrome, ffmpeg üzerinden libass ile (CHANGELOG 0.3.12). Kendi dosyanı yukarıdaki tezgâhta ölç.',
};
