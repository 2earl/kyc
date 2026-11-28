// Every string the person sees. Placeholders marked DRAFT are legal texts that counsel replaces
// (docs/COMPLIANCE.md); their version ids are what the server stores with the consent.
export const NOTICE_VERSION = 'notice-2026-11-draft';
export const CONSENT_VERSION = 'consent-2026-11-draft';
/** Separate consent for a special-category document (criminal record), COMPLIANCE §6a. */
export const DOC_CONSENT_VERSION = 'docconsent-2026-11-draft';

const tr = {
  title: 'Kimlik doğrulama',
  intro: 'Kimliğinizi doğrulamak için kısa bir yüz kontrolü yapılacak ve kimlik kartınız okunacak.',
  noticeDraft: 'TASLAK: Aydınlatma metni (KVKK m.10) hukuk danışmanı tarafından yazılacaktır.',
  consent:
    'Yüzümün ve kimlik kartımın görüntülerinin, kimlik doğrulama amacıyla işlenmesine açık rıza veriyorum.',
  accept: 'Devam et',
  decline: 'Vazgeç',
  needConsent: 'Devam etmek için açık rıza gerekir.',
  camera: 'Kamera izni gerekiyor. Tarayıcı ayarlarından kameraya izin verin.',
  noCamera: 'Kamera bulunamadı.',
  working: 'Lütfen bekleyin…',
  challenge: {
    turn_left: 'Başınızı yavaşça sola çevirin',
    turn_right: 'Başınızı yavaşça sağa çevirin',
    look_up: 'Yukarı bakın',
    look_down: 'Aşağı bakın',
    blink_twice: 'İki kez göz kırpın',
    smile: 'Gülümseyin',
    gesture_open_palm: 'Açık avucunuzu gösterin',
    gesture_victory: 'Zafer işareti yapın (V)',
    gesture_thumb_up: 'Başparmağınızı yukarı kaldırın',
    gesture_fist: 'Yumruk yapın',
    gesture_point_up: 'İşaret parmağınızı yukarı kaldırın',
  },
  retry: 'Tekrar deneyelim.',
  backOfCard: 'Kimlik kartının arka yüzünü gösterin',
  frontOfCard: 'Kimlik kartının ön yüzünü gösterin',
  cannot: 'Bunu yapamıyorum',
  cannotHelp: 'Bir yetkili görüntülerinizi inceleyecek.',
  modelsMissing:
    'Bu cihazda görüntü analizi başlatılamadı. "Bunu yapamıyorum" ile devam edebilirsiniz.',
  done: {
    approved: 'Doğrulama tamamlandı.',
    declined: 'Doğrulama tamamlanamadı.',
    review: 'Bilgileriniz incelenecek. Sonuç size bildirilecektir.',
    sent: 'Belgeleriniz alındı. İncelendikten sonra sonuç size bildirilecektir.',
    incomplete: 'Bazı belgeler hâlâ eksik. Aynı bağlantıyla daha sonra yükleyebilirsiniz.',
  },
  laterNote:
    'Eksik belgeyi daha sonra yükleyebilirsiniz. Bu bağlantıyı saklayın; kamera adımlarını tekrarlamanız gerekmez. 7 gün geçerlidir.',
  laterCopy: 'Bağlantıyı kopyala',
  laterCopied: 'Kopyalandı',
  docStep: 'Belge {i} / {n}: {name}',
  docHow:
    'Belgeyi e-Devlet’ten PDF olarak indirin. En fazla {days} gün önce alınmış olmalıdır. İndirmek için e-Devlet şifrenize ihtiyacınız olur.',
  docOpen: 'e-Devlet’i aç',
  docPick: 'PDF dosyasını seçin',
  docUpload: 'Yükle',
  docSkip: 'Şimdi yükleyemiyorum',
  docSkipNote: 'Atlarsanız başvurunuz eksik belgeyle incelemeye gider.',
  docTooBig: 'Dosya çok büyük (en fazla 650 KB).',
  docNotPdf: 'Bu bir PDF dosyası değil.',
  docRejected: 'Dosya kabul edilmedi. Başka bir dosya deneyin.',
  docSensitiveDraft: 'TASLAK: Bu rıza metni hukuk danışmanı tarafından yazılacaktır.',
  docSensitiveConsent:
    'Bu belge özel nitelikli kişisel veri içerir. Yalnızca bu doğrulama için ve yalnızca kayıt olup olmadığı bilgisiyle sınırlı olarak işlenmesine ayrıca açık rıza veriyorum.',
  expired: 'Bağlantının süresi doldu.',
  error: 'Bir sorun oluştu. Lütfen tekrar deneyin.',
};
export type Strings = typeof tr;

const en: Strings = {
  title: 'Identity verification',
  intro: 'We will run a short face check and read your ID card.',
  noticeDraft: 'DRAFT: The privacy notice (KVKK art. 10) is to be written by counsel.',
  consent:
    'I explicitly consent to the processing of images of my face and ID card for identity verification.',
  accept: 'Continue',
  decline: 'Decline',
  needConsent: 'Explicit consent is required to continue.',
  camera: 'Camera permission is needed. Allow the camera in your browser settings.',
  noCamera: 'No camera found.',
  working: 'Please wait…',
  challenge: {
    turn_left: 'Slowly turn your head to the left',
    turn_right: 'Slowly turn your head to the right',
    look_up: 'Look up',
    look_down: 'Look down',
    blink_twice: 'Blink twice',
    smile: 'Smile',
    gesture_open_palm: 'Show your open palm',
    gesture_victory: 'Make a victory sign (V)',
    gesture_thumb_up: 'Give a thumbs up',
    gesture_fist: 'Make a fist',
    gesture_point_up: 'Point your finger up',
  },
  retry: "Let's try again.",
  backOfCard: 'Show the back of your ID card',
  frontOfCard: 'Show the front of your ID card',
  cannot: "I can't do this",
  cannotHelp: 'A person will look at your images.',
  modelsMissing:
    'Image analysis could not start on this device. You can continue with "I can\'t do this".',
  done: {
    approved: 'Verification complete.',
    declined: 'Verification could not be completed.',
    review: 'Your details will be reviewed. You will be told the result.',
    sent: 'Your documents have arrived. You will be told the result after they are checked.',
    incomplete: 'Some documents are still missing. You can upload them later with the same link.',
  },
  laterNote:
    'You can upload the missing document later. Keep this link; you will not need to repeat the camera steps. It is valid for 7 days.',
  laterCopy: 'Copy link',
  laterCopied: 'Copied',
  docStep: 'Document {i} / {n}: {name}',
  docHow:
    'Download the document from e-Devlet as a PDF. It must be at most {days} days old. You need your e-Devlet password to download it.',
  docOpen: 'Open e-Devlet',
  docPick: 'Choose the PDF file',
  docUpload: 'Upload',
  docSkip: "I can't upload it now",
  docSkipNote: 'If you skip, your application goes to review with a missing document.',
  docTooBig: 'The file is too large (at most 650 KB).',
  docNotPdf: 'This is not a PDF file.',
  docRejected: 'The file was not accepted. Try another file.',
  docSensitiveDraft: 'DRAFT: This consent text is to be written by counsel.',
  docSensitiveConsent:
    'This document contains special-category personal data. I give separate explicit consent to its processing for this verification only, limited to whether a record exists.',
  expired: 'This link has expired.',
  error: 'Something went wrong. Please try again.',
};

export const locales = { tr, en } as const;
export type Locale = keyof typeof locales;
