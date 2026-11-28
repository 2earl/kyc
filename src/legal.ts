/**
 * The service and data processing agreement customers accept at sign-up and invitation (CCR-13,
 * WP-31 v1). One document, Turkish first, English below; the Turkish text prevails. Published at
 * `/legal/agreement`; the version accepted is stored on the tenant (`dpa_version`). A change is a
 * new version: old versions stay published at `/legal/agreement/<version>`.
 *
 * Written by the implementation session on the owner's instruction to decide (2026-11-28). Not
 * reviewed by a lawyer; STATUS lists that review as the remaining step.
 */

export const AGREEMENT_VERSIONS = ['2026-11-28'] as const;
export type AgreementVersion = (typeof AGREEMENT_VERSIONS)[number];

interface Party {
  name: string | null;
  address: string | null;
  mersis_no: string | null;
  kep: string | null;
  email: string | null;
}

type Section = [title: string, paragraphs: string[]];

function tr(op: string, support: string): Section[] {
  return [
    [
      '1. Taraflar ve konu',
      [
        `Bu sözleşme, 2earl KYC hizmetini sunan ${op} ("İşletmeci") ile hizmete kaydolan ya da daveti kabul eden kurum ("Müşteri") arasındadır. Müşteri adına onay veren kişi, kurumu bağlamaya yetkili olduğunu beyan eder.`,
        'Hizmet; Müşterinin kendi müşterilerinin ("Kişiler") kimliğini uzaktan doğrulaması için canlılık kontrolü, T.C. kimlik kartı okuma, e-Devlet belgelerinin incelenmesi, inceleme ekranları ve API’dir.',
      ],
    ],
    [
      '2. Hizmetin niteliği',
      [
        'Hizmet, tarayıcıda yapılan kontroller ve insan incelemesine dayanır (güvence düzeyi AL1). Kimlik kartının çipi okunmaz ve resmî nüfus kayıtlarına sorgu yapılmaz; sonuçlarda bu kontroller "yapılmadı" olarak görünür. Bir doğrulama sonucunun kendi yükümlülükleri için yeterli olup olmadığına Müşteri karar verir.',
        'Varsayılan iş akışında her oturum bir kişi tarafından incelenir. Müşteri bir iş akışını otomatik onaya çevirirse, bunun sonuçlarından kendisi sorumludur.',
      ],
    ],
    [
      '3. Plan, ücret ve ödeme',
      [
        'Ücretler Müşterinin seçtiği planda yazılıdır ve KDV hariçtir. Aylık ücret dönem başında, plana dahil olanı aşan kullanım dönem sonunda faturalanır. Ücretsiz plan, deneme amaçlıdır ve hizmet seviyesi taahhüdü içermez.',
        'Ödeme PayPal ile ya da havale/EFT ile yapılır; havale ile ödenen plan, ödeme hesaba geçtiğinde etkinleşir. Vadesinde ödenmeyen ücret için İşletmeci, yazılı bildirimden 14 gün sonra hizmeti askıya alabilir.',
        'İşletmeci fiyatları en az 30 gün önce bildirerek değiştirebilir; değişiklik Müşterinin sonraki döneminden itibaren uygulanır.',
      ],
    ],
    [
      '4. Süre ve fesih',
      [
        'Sözleşme aylık dönemlerle kendiliğinden uzar. Taraflardan biri dilediği zaman feshedebilir; fesih içinde bulunulan dönemin sonunda geçerli olur. Esaslı ihlalde fesih, ihlalin 14 gün içinde giderilmemesi hâlinde derhal yapılabilir.',
        'Fesihten sonra 30 gün içinde Müşteri verilerini API ile alabilir; bu sürenin sonunda kişisel veriler 6. maddeye göre silinir. Yasal saklama yükümlülüğü olan kayıtlar (karar kayıtları, denetim izi, faturalar) bu süreler boyunca saklanır.',
      ],
    ],
    [
      '5. Veri işleme: roller',
      [
        '6698 sayılı Kişisel Verilerin Korunması Kanunu ("KVKK") bakımından Kişilerin verileri için Müşteri veri sorumlusu, İşletmeci veri işleyendir. İşletmeci bu verileri yalnız Müşterinin talimatıyla, hizmeti sunmak için işler; kendi amaçları için kullanmaz, satmaz ve başkasıyla paylaşmaz.',
        'İşlenen veriler: kimlik bilgileri (ad, soyad, T.C. kimlik no, doğum tarihi, belge numarası ve geçerlilik tarihi), yüz görüntüleri ve canlılık kontrolü sırasında alınan kareler (biyometrik veri), kimlik kartı görüntüleri, Müşterinin istediği e-Devlet belgeleri (ör. yerleşim yeri, nüfus kayıt örneği; yalnız İşletmecinin uyumluluk onayıyla adli sicil kaydı), cihaz ve oturum bilgileri.',
        'Biyometrik veriler ve adli sicil kayıtları özel nitelikli kişisel veridir. Bunların işlenmesi için hukuki dayanağın (KVKK m. 6, genellikle açık rıza) varlığından Müşteri sorumludur. Hizmet, Kişiden aydınlatma ve açık rıza metnini Müşteri adına alır ve kaydeder; metnin içeriği Müşterinin sorumluluğundadır.',
      ],
    ],
    [
      '6. Saklama ve silme',
      [
        'Kanıtlar (görüntüler ve belgeler) Müşterinin iş akışında seçtiği süre kadar saklanır (standart 30 gün, kısa 7 gün ya da saklamadan) ve sonra kripto-imha yöntemiyle silinir. Müşteri bir oturumun ya da bir Kişinin verisini API ile her an sildirebilir.',
        'Karar, güvence düzeyi ve denetim kayıtları kişisel veri içermeden saklanır.',
      ],
    ],
    [
      '7. Güvenlik',
      [
        'İşletmeci KVKK m. 12 uyarınca uygun teknik ve idari tedbirleri alır: verilerin oturum başına anahtarla şifrelenmesi (AES-256-GCM), müşteriler arasında yalıtım, erişimlerin iki aşamalı doğrulamayla sınırlanması, her görüntüleme ve kararın değiştirilemez denetim kaydı, personelin gizlilik yükümlülüğü ve yalnız görev gereği erişim.',
        'Bir veri ihlalini öğrenen İşletmeci, Müşteriyi gecikmeksizin ve en geç 24 saat içinde bilgilendirir; Müşterinin Kurula ve Kişilere bildirimi için gereken bilgileri sağlar.',
      ],
    ],
    [
      '8. Alt işleyenler ve yurt dışına aktarım',
      [
        'Hizmet, Cloudflare, Inc. altyapısında çalışır; veriler Avrupa Birliği içindeki veri merkezlerinde tutulur ve işlenir. Bu, KVKK m. 9 kapsamında yurt dışına aktarımdır; İşletmeci aktarım için Kurulun ilan ettiği standart sözleşmeyi Cloudflare ile yapar ve Kurula bildirir. Müşteri, bu aktarımı Kişilere yaptığı aydınlatmada belirtir.',
        'İşletmeci yeni bir alt işleyen eklemeden en az 30 gün önce Müşteriye bildirir; Müşteri haklı gerekçeyle itiraz ederse sözleşmeyi o tarihten itibaren feshedebilir.',
      ],
    ],
    [
      '9. Kişilerin hakları ve denetim',
      [
        'İşletmeci, Kişilerin KVKK m. 11 başvurularını yanıtlaması için Müşteriye yardım eder; doğrudan gelen başvuruyu Müşteriye iletir.',
        'Müşteri, yılda bir kez ve 30 gün önceden bildirerek, bu sözleşmeye uyumu gösteren bilgi ve belgeleri isteyebilir. İşletmeci güvenlik belgelerini ve tehdit modelini bu amaçla paylaşır.',
      ],
    ],
    [
      '10. Sorumluluk',
      [
        'Tarafların bu sözleşmeden doğan toplam sorumluluğu, zararın doğduğu tarihten önceki 12 ayda Müşterinin ödediği ücretlerle sınırlıdır. Kast, ağır kusur, kişisel verilerin bu sözleşmeye aykırı işlenmesi ve ödeme yükümlülükleri bu sınıra tabi değildir.',
        'İşletmeci, Müşterinin bir doğrulama sonucuna dayanarak verdiği kararlardan sorumlu değildir.',
      ],
    ],
    [
      '11. Uygulanacak hukuk ve iletişim',
      [
        'Bu sözleşmeye Türkiye Cumhuriyeti hukuku uygulanır; uyuşmazlıklarda İstanbul (Çağlayan) mahkemeleri ve icra daireleri yetkilidir.',
        `Bildirimler İşletmecinin aşağıdaki adreslerine ve Müşterinin hesabındaki sahip e-posta adresine yapılır. Destek: ${support}.`,
      ],
    ],
  ];
}

function en(op: string, support: string): Section[] {
  return [
    [
      '1. Parties and subject',
      [
        `This agreement is between ${op} (the "Operator"), which provides 2earl KYC, and the organization that signs up or accepts an invitation (the "Customer"). The person accepting for the Customer declares that they may bind it.`,
        'The service verifies the identity of the Customer’s own customers ("Persons") remotely: liveness, reading the Turkish ID card, review of e-Devlet documents, review screens and an API.',
      ],
    ],
    [
      '2. What the service is',
      [
        'The service rests on checks in the browser and human review (assurance level AL1). The ID card chip is not read and no official registry is queried; results show these checks as "not performed". Whether a result is enough for its own obligations is the Customer’s decision.',
        'The default workflow has a person review every session. A Customer that switches a workflow to automatic approval is responsible for the consequences.',
      ],
    ],
    [
      '3. Plan, fees and payment',
      [
        'Fees are those of the plan the Customer chose, VAT excluded. The monthly fee is billed at the start of the period, use beyond the plan at its end. The free plan is for trying the service and carries no service level.',
        'Payment is by PayPal or bank transfer; a plan paid by transfer goes live when the payment arrives. For fees not paid when due, the Operator may suspend the service 14 days after written notice.',
        'The Operator may change prices with at least 30 days’ notice, applying from the Customer’s next period.',
      ],
    ],
    [
      '4. Term and termination',
      [
        'The agreement renews monthly. Either party may end it at any time, effective at the end of the current period; for a material breach not cured within 14 days, at once.',
        'For 30 days after the end the Customer may retrieve its data through the API; then personal data is deleted under clause 6. Records the law requires to be kept (decisions, audit trail, invoices) are kept for those periods.',
      ],
    ],
    [
      '5. Data processing: roles',
      [
        'Under Turkish Law No. 6698 on the Protection of Personal Data ("KVKK"), the Customer is the controller and the Operator the processor of the Persons’ data. The Operator processes it only on the Customer’s instructions, to provide the service; it does not use it for its own purposes, sell it or share it.',
        'Data processed: identity data (names, Turkish ID number, date of birth, document number and expiry), face images and frames taken during liveness (biometric data), images of the ID card, the e-Devlet documents the Customer asks for (e.g. residence, population register; criminal record only with the Operator’s compliance approval), device and session data.',
        'Biometric data and criminal records are special categories of personal data. The Customer is responsible for the legal basis of their processing (KVKK art. 6, usually explicit consent). The service collects and records the Person’s notice and explicit consent on the Customer’s behalf; the content of that text is the Customer’s responsibility.',
      ],
    ],
    [
      '6. Retention and deletion',
      [
        'Evidence (images and documents) is kept for the period the Customer chose in its workflow (standard 30 days, short 7 days, or not kept) and then deleted by crypto-shredding. The Customer can have a session’s or a Person’s data deleted at any time through the API.',
        'Decisions, assurance levels and audit records are kept without personal data.',
      ],
    ],
    [
      '7. Security',
      [
        'The Operator takes appropriate technical and organizational measures under KVKK art. 12: encryption with a key per session (AES-256-GCM), isolation between customers, access only with two-step verification, a tamper-evident audit record of every view and decision, confidentiality obligations of staff and access only where their task needs it.',
        'On learning of a data breach the Operator informs the Customer without delay and within 24 hours at the latest, and gives the information the Customer needs to notify the Board and the Persons.',
      ],
    ],
    [
      '8. Sub-processors and transfer abroad',
      [
        'The service runs on the infrastructure of Cloudflare, Inc.; data is stored and processed in data centres in the European Union. This is a transfer abroad under KVKK art. 9; the Operator concludes the Board’s standard contract with Cloudflare for it and notifies the Board. The Customer mentions this transfer in its notice to Persons.',
        'The Operator gives at least 30 days’ notice before adding a sub-processor; a Customer with a reasonable objection may end the agreement from that date.',
      ],
    ],
    [
      '9. Persons’ rights and audit',
      [
        'The Operator helps the Customer answer Persons’ requests under KVKK art. 11 and forwards any request it receives directly.',
        'Once a year, with 30 days’ notice, the Customer may ask for the information and documents that show compliance with this agreement. The Operator shares its security documentation and threat model for this.',
      ],
    ],
    [
      '10. Liability',
      [
        'Each party’s total liability under this agreement is limited to the fees the Customer paid in the 12 months before the damage arose. Intent, gross negligence, processing personal data in breach of this agreement and payment obligations are not limited.',
        'The Operator is not liable for decisions the Customer takes on the basis of a verification result.',
      ],
    ],
    [
      '11. Law and notices',
      [
        'Turkish law governs this agreement; the courts and enforcement offices of Istanbul (Çağlayan) have jurisdiction.',
        `Notices go to the Operator’s addresses below and to the owner email address on the Customer’s account. Support: ${support}.`,
      ],
    ],
  ];
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const LEGAL_CSS = `body{margin:0;background:#f7f7f8;color:#1c1b1f;font:16px/1.6 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
.band{height:6px;background:linear-gradient(90deg,#ed1c24 0 25%,#f15a24 25% 50%,#f7931e 50% 75%,#fbb03b 75%)}
main{max-width:760px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:28px;line-height:1.25;margin:0 0 8px}h2{font-size:18px;margin:28px 0 8px}
.meta{color:#5c5a60;font-size:14px}.lang{border-top:1px solid #e2e1e5;margin-top:40px;padding-top:8px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;font-size:14px}dt{color:#5c5a60}
a{color:#b23a0c}@media (prefers-color-scheme:dark){body{background:#151417;color:#ece9ee}.meta,dt{color:#b0acb5}a{color:#ff9a6b}}`;

export function agreementHtml(
  version: AgreementVersion,
  op: Party,
  support: { email: string; hours: string },
): string {
  const name = op.name ?? '2earl';
  const supportLine = `${support.email} (${support.hours})`;
  const part = (sections: Section[]) =>
    sections
      .map(([title, ps]) => `<h2>${esc(title)}</h2>${ps.map((p) => `<p>${esc(p)}</p>`).join('')}`)
      .join('');
  const facts: [string, string | null][] = [
    ['Unvan / Name', op.name],
    ['Adres / Address', op.address],
    ['MERSİS', op.mersis_no],
    ['KEP', op.kep],
    ['E-posta / Email', op.email],
  ];
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>2earl KYC · Hizmet ve Veri İşleme Sözleşmesi</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/legal/legal.css"></head>
<body><div class="band"></div><main>
<h1>2earl KYC · Hizmet ve Veri İşleme Sözleşmesi</h1>
<p class="meta">Sürüm / Version ${esc(version)} · Türkçe metin esastır; İngilizcesi bilgi içindir. The Turkish text prevails.</p>
<dl>${facts
    .filter(([, v]) => v)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v ?? '')}</dd>`)
    .join('')}</dl>
${part(tr(name, supportLine))}
<div class="lang" lang="en"><h1>Service and Data Processing Agreement</h1>${part(en(name, supportLine))}</div>
</main></body></html>`;
}
