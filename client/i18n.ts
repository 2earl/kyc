// Every string the person sees. Placeholders marked DRAFT are legal texts that counsel replaces
// (docs/COMPLIANCE.md); their version ids are what the server stores with the consent.
// Turkish is the default; the company chooses the language per session and the person can switch.
import type { ChallengeType, ReasonCode } from '../src/contracts';

export const NOTICE_VERSION = 'notice-2026-11-draft';
export const CONSENT_VERSION = 'consent-2026-11b-draft';
/** Layer 1 asks only for the face: its consent names no card and no transfer abroad. */
export const CONSENT_FACE_VERSION = 'consent-face-2026-11-draft';
export const consentVersion = (layer: 1 | 2 | 3) =>
  layer === 1 ? CONSENT_FACE_VERSION : CONSENT_VERSION;
/** Separate consent for a special-category document (criminal record), COMPLIANCE §6a. */
export const DOC_CONSENT_VERSION = 'docconsent-2026-11-draft';

const tr = {
  lang: 'tr',
  langName: 'Türkçe',
  otherLang: 'English',
  switchLang: 'Switch to English',
  pageTitle: 'Kimlik doğrulama',
  connecting: 'Güvenli bağlantı kuruluyor…',
  handoff: {
    eyebrow: 'Telefonla devam edin',
    title: 'Bu doğrulama telefonda daha kolay',
    titleFor: '{tenant} kimliğinizi doğrulamanızı istiyor',
    lede: 'Kimlik kartınızın fotoğrafı ve yüz adımı için telefonunuzun kamerası gerekir. Kodu telefonunuzla tarayın; doğrulama orada başlar.',
    ledeApp:
      'Kodu telefonunuzla tarayın. Uygulama yüklüyse orada, değilse telefonun tarayıcısında açılır.',
    steps: [
      'Telefonunuzun kamerasını açın.',
      'Kameranızı bu koda tutun ve çıkan bağlantıya dokunun.',
      'Telefondaki adımları izleyin. Bu sayfa kendiliğinden güncellenir.',
    ],
    qrLabel: 'Bu doğrulamanın bağlantısını taşıyan QR kod',
    here: 'Bu bilgisayarda devam et',
    hereNote:
      'Bilgisayarınızda kamera olmalı. Bir kez başlayınca bağlantı yalnızca o cihazda çalışır.',
    required: 'Bu doğrulama yalnızca telefonda yapılabilir.',
    waiting: 'Telefonunuz bekleniyor…',
    openedTitle: 'Telefonunuzda devam ediyorsunuz',
    openedText: 'Doğrulama telefonunuzda açıldı. Bitirdiğinizde bu sayfayı kapatabilirsiniz.',
    finishedTitle: 'Doğrulama tamamlandı',
    finishedText: 'Telefonunuzda bitirdiniz. Bu sayfayı kapatabilirsiniz.',
    stale: 'Bu sayfa bir süredir güncellenmedi. Telefonda bir sorun olduysa sayfayı yenileyin.',
    private: 'Bu kod sizin kişisel bağlantınızdır; başkasıyla paylaşmayın.',
  },
  secured: 'Şifreli bağlantı',
  steps: { consent: 'Onay', face: 'Yüz', card: 'Kimlik kartı', docs: 'Belgeler' },
  stepOf: 'Adım {i} / {n}',

  welcomeTitle: 'Kimliğinizi doğrulayalım',
  requestedBy: '{tenant} sizden kimlik doğrulaması istiyor. Yaklaşık 3 dakika sürer.',
  requestedByNone: 'Sizden kimlik doğrulaması istendi. Yaklaşık 3 dakika sürer.',
  planTitle: 'Neler yapacağız',
  planFace: 'Yüz kontrolü',
  planFaceText: 'Kameraya bakıp birkaç basit hareket yapacaksınız.',
  planCard: 'Kimlik kartı',
  planCardText: 'T.C. kimlik kartınızın iki yüzünün fotoğrafını çekeceksiniz.',
  planDocs: 'Belgeler',
  planDocsText: 'İstenirse e-Devlet’ten aldığınız belgeleri yükleyeceksiniz.',
  readyTitle: 'Başlamadan önce',
  readyCard: 'T.C. kimlik kartınızı yanınıza alın.',
  readyLight: 'Aydınlık bir yerde olun; ışık arkanızda olmasın.',
  readyFace: 'Gözlük, şapka veya maske varsa çıkarın.',
  privacyTitle: 'Kişisel verileriniz',
  noticeDraft: 'TASLAK: Aydınlatma metni (KVKK m.10) hukuk danışmanı tarafından yazılacaktır.',
  draftService: 'Taslak hizmet: bu doğrulama deneme amaçlıdır; hizmet henüz yayında değildir.',
  consent:
    'Yüzümün ve kimlik kartımın görüntülerinin, kimlik doğrulama amacıyla işlenmesine açık rıza veriyorum. Kimlik kartımın fotoğraflarının, okunması için yurt dışındaki bir hizmet sağlayıcıya (Anthropic) aktarılmasına da açık rıza veriyorum.',
  consentFace: 'Yüzümün görüntülerinin, kimlik doğrulama amacıyla işlenmesine açık rıza veriyorum.',
  accept: 'Onaylıyorum, başla',
  decline: 'Şimdi değil',
  needConsent: 'Devam etmek için kutuyu işaretleyin.',

  cameraTitle: 'Kamerayı açıyoruz',
  cameraAsk: 'Tarayıcınız kamera izni isteyecek. Devam etmek için “İzin ver”i seçin.',
  cameraProblem: {
    denied: {
      title: 'Kamera izni verilmedi',
      text: 'Adres çubuğundaki kamera simgesine dokunup izin verin, sonra “Tekrar dene”ye basın.',
    },
    none: {
      title: 'Kamera bulunamadı',
      text: 'Bu cihazda kullanılabilir bir kamera yok. Kamerasız devam ederseniz başvurunuzu bir yetkili inceler.',
    },
    busy: {
      title: 'Kamera kullanımda',
      text: 'Kamerayı kullanan başka bir uygulama veya sekme varsa kapatıp tekrar deneyin.',
    },
    insecure: {
      title: 'Bu tarayıcı kameraya izin vermiyor',
      text: 'Bağlantıyı Chrome, Safari veya Firefox’un güncel sürümünde açın.',
    },
  },
  tryAgain: 'Tekrar dene',
  continueWithout: 'Kamerasız devam et',

  preparing: 'Yüz kontrolü hazırlanıyor…',
  modelsTitle: 'Yüz kontrolü bu cihazda çalışmıyor',
  modelsText:
    'Sorun değil: kimlik kartınızın fotoğraflarını çekeceğiz ve başvurunuzu bir yetkili inceleyecek.',
  continue: 'Devam et',

  faceTitle: 'Yüz kontrolü',
  alignTitle: 'Doğrudan kameraya bakın',
  face: {
    no_face: 'Yüzünüzü çerçevenin içine getirin',
    many_faces: 'Görüntüde yalnızca siz olun',
    too_far: 'Biraz yaklaşın',
    too_close: 'Biraz uzaklaşın',
    off_centre: 'Yüzünüzü ortalayın',
    not_straight: 'Başınızı düz tutun, kameraya bakın',
    hold: 'Böyle kalın…',
  },
  movementOf: 'Hareket {i} / {n}',
  challenge: {
    turn_left: 'Başınızı yavaşça sola çevirin',
    turn_right: 'Başınızı yavaşça sağa çevirin',
    look_up: 'Yavaşça yukarı bakın',
    look_down: 'Yavaşça aşağı bakın',
    blink_twice: 'İki kez göz kırpın',
    smile: 'Gülümseyin',
    gesture_open_palm: 'Açık avucunuzu yüzünüzün yanında gösterin',
    gesture_victory: 'Yüzünüzün yanında zafer işareti (V) yapın',
    gesture_thumb_up: 'Yüzünüzün yanında başparmağınızı kaldırın',
    gesture_fist: 'Yüzünüzün yanında yumruk yapın',
    gesture_point_up: 'Yüzünüzün yanında işaret parmağınızı kaldırın',
  } satisfies Record<ChallengeType, string>,
  checking: 'Kontrol ediliyor…',
  stepDone: 'Tamam',
  retry: {
    LIVENESS_WRONG_ACTION: 'Hareketi göremedik. Bir kez daha, biraz daha belirgin yapın.',
    LIVENESS_TIMEOUT: 'Süre doldu. Bir kez daha deneyelim.',
    LIVENESS_MULTIPLE_FACES: 'Görüntüde birden fazla yüz vardı. Yalnız olduğunuzda tekrar deneyin.',
    LIVENESS_DISCONTINUOUS:
      'Görüntü kesildi. Yüzünüz çerçevede kalsın, hareketi yavaş ve kesintisiz yapın.',
    other: 'Olmadı, bir kez daha deneyelim.',
  } as Partial<Record<ReasonCode, string>> & { other: string },

  cannot: 'Bunu yapamıyorum',
  cannotTitle: 'Bu adımı atlamak istiyor musunuz?',
  cannotText: 'Başvurunuzu bir yetkili inceler; sonuç biraz daha geç gelebilir.',
  cannotYes: 'Evet, atla',
  cannotNo: 'Hayır, devam et',

  cardTitle: { front: 'Kimlik kartının ön yüzü', back: 'Kimlik kartının arka yüzü' },
  cardHint:
    'Kartı düz ve koyu bir zemine koyun, çerçeveyi doldursun. Yazılar net olmalı, parlama olmamalı.',
  cardHintSelfie: 'Kartı kameraya doğru, çerçeveyi dolduracak şekilde tutun.',
  cardChip: 'Kartı çerçeveye yerleştirin',
  // CCR-23: what the camera sees, live; the photo takes itself when the card is clear.
  cardIssue: {
    no_card: 'Kartı çerçeveye yerleştirin',
    too_far: 'Kartı biraz yaklaştırın',
    not_straight: 'Kartı düz tutun, çerçeveye hizalayın',
    dark: 'Ortam karanlık: daha aydınlık bir yere geçin',
    glare: 'Parlama var: kartın açısını biraz değiştirin',
    blur: 'Netleşiyor, kıpırdamadan tutun',
    hold_still: 'Kıpırdamadan tutun',
    ok: 'Harika, sabit tutun…',
  },
  cardAutoSlow:
    'Fotoğraf kart net görününce kendiliğinden çekilir. Olmuyorsa düğmeye basarak kendiniz çekebilirsiniz.',
  torchOn: 'Işığı aç',
  torchOff: 'Işığı kapat',
  reviewCardText: {
    front: 'Kartın tamamı görünüyor mu? Fotoğrafınız, adınız ve numaralar net, parlama yok mu?',
    back: 'Kartın tamamı görünüyor mu? Alttaki üç satırlık kod harf harf okunuyor, parlama yok mu?',
  },
  shutter: 'Fotoğrafı çek',
  reviewTitle: 'Fotoğraf okunaklı mı?',
  reviewText: 'Tüm yazılar okunuyor, parlama ve bulanıklık yok mu?',
  usePhoto: 'Bu fotoğrafı kullan',
  retake: 'Yeniden çek',
  photoFailed: 'Fotoğraf çekilemedi. Tekrar deneyin.',
  cardRetry: 'Fotoğraf kabul edilmedi. Lütfen yeniden çekin.',

  working: 'Gönderiliyor…',
  readingTitle: 'Kimlik kartınız kontrol ediliyor',
  readingText:
    'Kartın gerçek bir T.C. kimlik kartı olduğunu ve bilgilerinin tutarlı olduğunu kontrol ediyoruz.',
  reading: 'Birkaç saniye sürer…',
  cardProblem: {
    not_id_card:
      'Bu bir T.C. kimlik kartı gibi görünmüyor. Kartınızın önce ön, sonra arka yüzünü çekin.',
    glare: 'Kartta parlama var. Işığa göre açıyı biraz değiştirip yeniden çekin.',
    blur: 'Fotoğraf bulanık. Kartı sabit tutun, netleşince çekin.',
    cropped: 'Kartın bir kısmı görünmüyor. Kartın tamamı çerçevenin içinde olsun.',
    dark: 'Fotoğraf çok karanlık. Daha aydınlık bir yerde yeniden çekin.',
    unreadable:
      'Kartın yazıları okunamadı. Kartı düz tutup yazılar net çıkacak şekilde yeniden çekin.',
  },

  docStep: 'Belge {i} / {n}',
  docHow:
    'Belgeyi e-Devlet’ten PDF olarak indirin. En fazla {days} gün önce alınmış olmalıdır. İndirmek için e-Devlet şifrenize ihtiyacınız olur.',
  docOpen: 'e-Devlet’i aç',
  docPick: 'PDF dosyasını seçin',
  docPickHint: 'En fazla 650 KB',
  docChosen: 'Seçilen dosya: {name}',
  docUpload: 'Belgeyi gönder',
  docSkip: 'Şimdi yükleyemiyorum',
  docSkipNote: 'Atlarsanız başvurunuz eksik belgeyle incelemeye gider.',
  docTooBig: 'Dosya çok büyük (en fazla 650 KB).',
  docNotPdf: 'Bu bir PDF dosyası değil.',
  docRejected: 'Dosya kabul edilmedi. Başka bir dosya deneyin.',
  docQrReading: 'Belgenin karekodu okunuyor…',
  docQrOk: 'e-Devlet karekodu okundu.',
  docNoQr:
    'Bu PDF’te e-Devlet karekodu bulunamadı. Belgeyi e-Devlet’ten indirdiğiniz hâliyle, değiştirmeden yükleyin.',
  docSensitiveDraft: 'TASLAK: Bu rıza metni hukuk danışmanı tarafından yazılacaktır.',
  docSensitiveConsent:
    'Bu belge özel nitelikli kişisel veri içerir. Yalnızca bu doğrulama için ve yalnızca kayıt olup olmadığı bilgisiyle sınırlı olarak işlenmesine ayrıca açık rıza veriyorum.',

  done: {
    approved: {
      title: 'Kimliğiniz doğrulandı',
      text: 'Teşekkürler, her şey tamam.',
    },
    declined: {
      title: 'Doğrulama tamamlanamadı',
      text: 'Bu sefer kimliğinizi doğrulayamadık. Ne yapabileceğinizi sizi yönlendiren kurum söyleyecektir.',
    },
    review: {
      title: 'Başvurunuz alındı',
      text: 'Bilgilerinizi bir yetkili inceleyecek. Sonuç size sizi yönlendiren kurum tarafından bildirilecek.',
    },
    sent: {
      title: 'Belgeleriniz alındı',
      text: 'İncelendikten sonra sonuç size bildirilecek.',
    },
    incomplete: {
      title: 'Bazı belgeler hâlâ eksik',
      text: 'Aynı bağlantıyla daha sonra yükleyebilirsiniz.',
    },
    elsewhere: {
      title: 'Bu bağlantı başka bir cihazda açıldı',
      text: 'Doğrulamaya bağlantıyı ilk açtığınız telefonda ve tarayıcıda devam edin. Bağlantıyı siz açmadıysanız sizi yönlendiren kurumdan yeni bir bağlantı isteyin.',
    },
    nolink: {
      title: 'Bağlantıyı yeniden açın',
      text: 'Size gönderilen mesajdaki bağlantıya yeniden dokunun. Başladığınız doğrulama kaldığı yerden devam eder.',
    },
    submitted: {
      title: 'Doğrulamanız zaten gönderildi',
      text: 'Bu bağlantıyla yapılacak bir şey kalmadı. Sonucu sizi yönlendiren kurum bildirecek.',
    },
    expired: {
      title: 'Bu bağlantı artık geçerli değil',
      text: 'Süresi dolmuş ya da zaten kullanılmış. Sizi yönlendiren kurumdan yeni bir bağlantı isteyin.',
    },
    error: {
      title: 'Bir sorun oluştu',
      text: 'Bağlantınızı kontrol edip sayfayı yenileyin. Sorun sürerse sizi yönlendiren kurumdan yeni bir bağlantı isteyin.',
    },
  },
  returnTo: '{tenant} sayfasına dön',
  returnPlain: 'Geri dön',
  closeHint: 'Bu sayfayı kapatabilirsiniz.',
  laterTitle: 'Eksik belgeyi sonra getirin',
  laterNote:
    'Bu bağlantıyı saklayın; kamera adımlarını tekrarlamanız gerekmez. Bağlantı birkaç gün geçerlidir.',
  laterCopy: 'Bağlantıyı kopyala',
  laterCopied: 'Kopyalandı',
  laterPageTitle: 'Eksik belgeler',
  footer: 'Kimlik doğrulama hizmeti: 2earl KYC',
  videoLabel: 'Kamera görüntüsü',
};
export type Strings = typeof tr;

const en: Strings = {
  lang: 'en',
  langName: 'English',
  otherLang: 'Türkçe',
  switchLang: 'Türkçeye geç',
  pageTitle: 'Identity verification',
  connecting: 'Securing the connection…',
  handoff: {
    eyebrow: 'Continue on your phone',
    title: 'This verification is easier on a phone',
    titleFor: '{tenant} asks you to verify your identity',
    lede: 'The photos of your ID card and the face step need your phone’s camera. Scan the code with your phone; the verification starts there.',
    ledeApp:
      'Scan the code with your phone. It opens in the app if it is installed, otherwise in the phone’s browser.',
    steps: [
      'Open your phone’s camera.',
      'Point it at this code and tap the link that appears.',
      'Follow the steps on the phone. This page updates by itself.',
    ],
    qrLabel: 'QR code carrying the link to this verification',
    here: 'Continue on this computer',
    hereNote: 'Your computer needs a camera. Once started, the link works only on that device.',
    required: 'This verification can only be done on a phone.',
    waiting: 'Waiting for your phone…',
    openedTitle: 'You are continuing on your phone',
    openedText:
      'The verification is open on your phone. You can close this page when you have finished.',
    finishedTitle: 'Verification finished',
    finishedText: 'You finished on your phone. You can close this page.',
    stale:
      'This page has not updated for a while. If something went wrong on the phone, reload the page.',
    private: 'This code is your personal link; do not share it.',
  },
  secured: 'Encrypted connection',
  steps: { consent: 'Consent', face: 'Face', card: 'ID card', docs: 'Documents' },
  stepOf: 'Step {i} of {n}',

  welcomeTitle: "Let's verify your identity",
  requestedBy: '{tenant} has asked you to verify your identity. It takes about 3 minutes.',
  requestedByNone: 'You have been asked to verify your identity. It takes about 3 minutes.',
  planTitle: 'What happens',
  planFace: 'Face check',
  planFaceText: 'You look at the camera and make a few simple movements.',
  planCard: 'ID card',
  planCardText: 'You take a photo of both sides of your Turkish ID card.',
  planDocs: 'Documents',
  planDocsText: 'If asked, you upload documents from e-Devlet.',
  readyTitle: 'Before you start',
  readyCard: 'Have your Turkish ID card with you.',
  readyLight: 'Find a bright place, without light behind you.',
  readyFace: 'Take off glasses, hat or mask.',
  privacyTitle: 'Your personal data',
  noticeDraft: 'DRAFT: The privacy notice (KVKK art. 10) is to be written by counsel.',
  draftService: 'Draft service: this verification is a trial; the service is not launched yet.',
  consent:
    'I explicitly consent to the processing of images of my face and ID card for identity verification, including the transfer of my ID card photos to a service provider abroad (Anthropic) to read them.',
  consentFace:
    'I explicitly consent to the processing of images of my face for identity verification.',
  accept: 'I agree, start',
  decline: 'Not now',
  needConsent: 'Tick the box to continue.',

  cameraTitle: 'Turning on the camera',
  cameraAsk: 'Your browser will ask to use the camera. Choose “Allow” to continue.',
  cameraProblem: {
    denied: {
      title: 'Camera access was not allowed',
      text: 'Tap the camera icon in the address bar, allow access, then press “Try again”.',
    },
    none: {
      title: 'No camera found',
      text: 'This device has no camera we can use. If you continue without one, a person will review your application.',
    },
    busy: {
      title: 'The camera is in use',
      text: 'Close any other app or tab using the camera and try again.',
    },
    insecure: {
      title: 'This browser does not allow the camera',
      text: 'Open the link in a recent version of Chrome, Safari or Firefox.',
    },
  },
  tryAgain: 'Try again',
  continueWithout: 'Continue without camera',

  preparing: 'Preparing the face check…',
  modelsTitle: 'The face check does not work on this device',
  modelsText:
    'No problem: we will take photos of your ID card and a person will review your application.',
  continue: 'Continue',

  faceTitle: 'Face check',
  alignTitle: 'Look straight at the camera',
  face: {
    no_face: 'Bring your face into the frame',
    many_faces: 'Make sure only you are in view',
    too_far: 'Move a little closer',
    too_close: 'Move back a little',
    off_centre: 'Centre your face',
    not_straight: 'Keep your head straight and look at the camera',
    hold: 'Hold still…',
  },
  movementOf: 'Movement {i} of {n}',
  challenge: {
    turn_left: 'Slowly turn your head to the left',
    turn_right: 'Slowly turn your head to the right',
    look_up: 'Slowly look up',
    look_down: 'Slowly look down',
    blink_twice: 'Blink twice',
    smile: 'Smile',
    gesture_open_palm: 'Show your open palm next to your face',
    gesture_victory: 'Make a victory sign (V) next to your face',
    gesture_thumb_up: 'Give a thumbs up next to your face',
    gesture_fist: 'Make a fist next to your face',
    gesture_point_up: 'Point your finger up next to your face',
  },
  checking: 'Checking…',
  stepDone: 'Done',
  retry: {
    LIVENESS_WRONG_ACTION: 'We could not see the movement. Once more, a little more clearly.',
    LIVENESS_TIMEOUT: 'Time ran out. Let’s try once more.',
    LIVENESS_MULTIPLE_FACES: 'More than one face was in view. Try again when you are alone.',
    LIVENESS_DISCONTINUOUS:
      'The picture broke up. Keep your face in the frame and move slowly and smoothly.',
    other: 'That did not work. Let’s try once more.',
  },

  cannot: "I can't do this",
  cannotTitle: 'Skip this step?',
  cannotText: 'A person will review your application; the result may take a little longer.',
  cannotYes: 'Yes, skip',
  cannotNo: 'No, carry on',

  cardTitle: { front: 'Front of your ID card', back: 'Back of your ID card' },
  cardHint:
    'Lay the card on a flat, dark surface and fill the frame. The text must be sharp, with no glare.',
  cardHintSelfie: 'Hold the card towards the camera so that it fills the frame.',
  cardChip: 'Place the card inside the frame',
  cardIssue: {
    no_card: 'Place the card inside the frame',
    too_far: 'Bring the card a little closer',
    not_straight: 'Hold the card straight, lined up with the frame',
    dark: 'Too dark: move somewhere brighter',
    glare: 'Glare on the card: tilt it slightly',
    blur: 'Focusing, hold still',
    hold_still: 'Hold still',
    ok: 'Great, hold it there…',
  },
  cardAutoSlow:
    'The photo is taken by itself once the card is clear. If it does not happen, press the button to take it yourself.',
  torchOn: 'Light on',
  torchOff: 'Light off',
  reviewCardText: {
    front: 'Is the whole card visible? Are your photo, name and numbers sharp, with no glare?',
    back: 'Is the whole card visible? Can you read the three lines of code at the bottom letter by letter, with no glare?',
  },
  shutter: 'Take photo',
  reviewTitle: 'Is the photo readable?',
  reviewText: 'Can you read all the text, with no glare or blur?',
  usePhoto: 'Use this photo',
  retake: 'Retake',
  photoFailed: 'The photo could not be taken. Try again.',
  cardRetry: 'The photo was not accepted. Please take it again.',

  working: 'Sending…',
  readingTitle: 'Checking your ID card',
  readingText: 'We check that this is a genuine Turkish ID card and that its details agree.',
  reading: 'This takes a few seconds…',
  cardProblem: {
    not_id_card:
      'This does not look like a Turkish ID card. Photograph the front of your card, then the back.',
    glare: 'There is glare on the card. Tilt it a little away from the light and take it again.',
    blur: 'The photo is blurred. Hold the card still and take it when it is sharp.',
    cropped: 'Part of the card is missing. Keep the whole card inside the frame.',
    dark: 'The photo is too dark. Take it again somewhere brighter.',
    unreadable: 'The text on the card could not be read. Hold it flat so the text comes out sharp.',
  },

  docStep: 'Document {i} of {n}',
  docHow:
    'Download the document from e-Devlet as a PDF. It must be at most {days} days old. You need your e-Devlet password to download it.',
  docOpen: 'Open e-Devlet',
  docPick: 'Choose the PDF file',
  docPickHint: 'At most 650 KB',
  docChosen: 'Chosen file: {name}',
  docUpload: 'Send the document',
  docSkip: "I can't upload it now",
  docSkipNote: 'If you skip, your application goes to review with a missing document.',
  docTooBig: 'The file is too large (at most 650 KB).',
  docNotPdf: 'This is not a PDF file.',
  docRejected: 'The file was not accepted. Try another file.',
  docQrReading: 'Reading the document’s QR code…',
  docQrOk: 'e-Devlet QR code found.',
  docNoQr:
    'This PDF has no e-Devlet QR code. Upload the document exactly as you downloaded it from e-Devlet.',
  docSensitiveDraft: 'DRAFT: This consent text is to be written by counsel.',
  docSensitiveConsent:
    'This document contains special-category personal data. I give separate explicit consent to its processing for this verification only, limited to whether a record exists.',

  done: {
    approved: { title: 'Your identity is verified', text: 'Thank you, all done.' },
    declined: {
      title: 'Verification could not be completed',
      text: 'We could not verify your identity this time. The organisation that sent you will tell you what you can do.',
    },
    review: {
      title: 'Your application is in',
      text: 'A person will review your details. The organisation that sent you will tell you the result.',
    },
    sent: {
      title: 'Your documents have arrived',
      text: 'You will be told the result after they are checked.',
    },
    incomplete: {
      title: 'Some documents are still missing',
      text: 'You can upload them later with the same link.',
    },
    elsewhere: {
      title: 'This link was opened on another device',
      text: 'Continue on the phone and browser where you first opened the link. If that was not you, ask the organisation that sent you for a new link.',
    },
    nolink: {
      title: 'Open the link again',
      text: 'Tap the link in the message you were sent once more. A verification you started goes on where it stopped.',
    },
    submitted: {
      title: 'Your verification was already sent',
      text: 'There is nothing left to do with this link. The organisation that sent you will tell you the result.',
    },
    expired: {
      title: 'This link is no longer valid',
      text: 'It has expired or was already used. Ask the organisation that sent you for a new link.',
    },
    error: {
      title: 'Something went wrong',
      text: 'Check your connection and reload the page. If it keeps happening, ask the organisation that sent you for a new link.',
    },
  },
  returnTo: 'Back to {tenant}',
  returnPlain: 'Go back',
  closeHint: 'You can close this page.',
  laterTitle: 'Bring the missing document later',
  laterNote:
    'Keep this link; you will not need to repeat the camera steps. It stays valid for a few days.',
  laterCopy: 'Copy link',
  laterCopied: 'Copied',
  laterPageTitle: 'Missing documents',
  footer: 'Identity verification by 2earl KYC',
  videoLabel: 'Camera view',
};

export const locales = { tr, en } as const;
export type Locale = keyof typeof locales;

export const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
