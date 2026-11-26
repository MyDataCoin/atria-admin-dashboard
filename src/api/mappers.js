// Adapters between backend DTOs and the shapes the dashboard components expect.

// Backend properties carry no imagery yet — use a neutral placeholder so cards render.
const PLACEHOLDER_IMAGE =
  'https://images.unsplash.com/photo-1560518883-ce09059eeffa?auto=format&fit=crop&q=80&w=800';

/**
 * PropertyDto (swagger) -> dashboard property.
 * The backend model is leaner than the UI's; fields it doesn't provide
 * (type, city, developer, floors, images, …) are left empty/defaulted.
 */
// Backend property lifecycle (draft|open|completed) -> dashboard status
// (draft|active|archived). Falls back to isActive for older payloads without `status`.
function mapPropertyStatus(status, isActive) {
  switch ((status || '').toLowerCase()) {
    case 'open':
      return 'active';
    case 'completed':
      return 'archived';
    case 'coming_soon':
    case 'comingsoon':
    case 'announced':
      return 'coming_soon';
    case 'draft':
      return 'draft';
    case 'invalidated':
      return 'invalidated';
    default:
      return isActive ? 'active' : 'draft';
  }
}

export function mapPropertyFromApi(p) {
  // Backend returns PropertyImageDto { id, url, kind, caption } в порядке галереи — первый
  // элемент обложка. Плейсхолдер только когда картинок нет вообще.
  //
  // Держим два представления: `images` — просто URL'ы, их ждут существующие карусели, а `gallery`
  // несёт вид и подпись. Рендер обязан быть подписан как визуализация, и по одному URL этого не
  // узнать.
  const apiGallery = Array.isArray(p.images)
    ? p.images
        .map((img) =>
          typeof img === 'string'
            ? { id: null, url: img, kind: 'photo', caption: '' }
            : { id: img?.id ?? null, url: img?.url, kind: img?.kind || 'photo', caption: img?.caption || '' })
        .filter((img) => img.url)
    : [];
  const images = apiGallery.length > 0 ? apiGallery.map((img) => img.url) : [PLACEHOLDER_IMAGE];
  const gallery = apiGallery;

  return {
    id: p.id,
    name: p.name,
    description: p.description || '',
    // Backend lifecycle -> dashboard status. Single source of truth shared with the site:
    //   draft        -> admin-only (hidden from the public site)
    //   coming_soon  -> "скоро в продаже" (public site: "Скоро")
    //   open          -> "открыт к покупке" (open for purchase)
    //   completed     -> "распродан" (sold out / archived)
    // A fully sold-out open offering (availableTokens === 0) is shown as sold out even if
    // the backend hasn't flipped it to completed yet (backend should ideally auto-complete).
    status:
      mapPropertyStatus(p.status, p.isActive) === 'active' && p.availableTokens === 0
        ? 'archived'
        : mapPropertyStatus(p.status, p.isActive),

    // Token economics (live on the property in this backend).
    currency: p.currency,
    tokenPrice: p.tokenPrice,
    availableTokens: p.availableTokens,
    totalTokens: p.totalTokens,

    // Порог входа выпуска и его цена — приходят с бэкенда, показываются в карточке.
    minPurchaseTokens: p.minPurchaseTokens ?? 1,
    minPurchaseAmount: p.minPurchaseAmount ?? 0,
    // Стоимость выпуска и можно ли ещё менять условия. Решает бэкенд: черновик или «скоро»,
    // ничего не зарезервировано, контракт не задеплоен.
    totalValue: p.totalValue ?? null,
    issueTermsEditable: p.issueTermsEditable === true,
    // Площадь на токен: расчётный эквивалент для показа рядом с количеством, не единица учёта.
    areaPerTokenSqM: p.areaPerTokenSqM ?? null,

    // Sales temporarily halted by admin — the public site must block "buy" while true.
    // Backend flag name TBD; accept a few likely spellings.
    paused: !!(p.salesPaused ?? p.isPaused ?? p.paused),

    // Object-info characteristics, now persisted on the backend (PropertyDto). Country is not
    // stored server-side yet, so it stays empty.
    type: p.propertyType || '',
    city: p.city || '',
    country: '',
    address: p.address || '',
    developer: p.developer || '',
    floors: p.floors ?? null,
    completionYear: p.yearBuilt ?? null,
    images,
    gallery,
    image: images[0],

    // Documents persisted on the backend (PropertyDocumentDto { id, url, fileName, contentType }).
    documents: Array.isArray(p.documents)
      ? p.documents.map((d) => ({
          id: d.id,
          fileName: d.fileName,
          url: d.url,
          contentType: d.contentType,
          // Что это за документ и как его называть в списке. displayName считает бэкенд:
          // название, а если его не давали — имя файла.
          category: d.category || 'unspecified',
          title: d.title || null,
          displayName: d.displayName || d.fileName,
        }))
      : [],

    // Unit inside a building (null / '' for a standalone issue). The building itself issues
    // nothing — these fields describe WHICH apartment or garage this issue is.
    buildingId: p.buildingId || null,
    unitType: p.unitType && p.unitType !== 'unspecified' ? p.unitType : '',
    unitNumber: p.unitNumber || '',
    floorNumber: p.floorNumber ?? null,
    // Parking address of a garage / parking space. Empty for every other unit type.
    section: p.section || '',
    row: p.row || '',
    spot: p.spot || '',
    roomCount: p.roomCount ?? null,
    totalAreaSqM: p.totalAreaSqM ?? null,
    rooms: Array.isArray(p.rooms)
      ? p.rooms.map((r) => ({ id: r.id, name: r.name, areaSqM: r.areaSqM }))
      : [],
    // Sum of the rooms as computed by the backend — compare with totalAreaSqM to flag a plan
    // that does not add up. The server deliberately does not reject a mismatch.
    roomsAreaSqM: p.roomsAreaSqM ?? 0,

    // Описательные характеристики карточки (Блок А). Полезная площадь — отдельно от общей:
    // это занимаемая площадь без стен и мест общего пользования, и бэкенд не даёт ей превысить
    // общую. Назначение по документам держим отдельно от type: type — фильтр каталога,
    // documentedUse — то, что написано в правоустанавливающих.
    usableAreaSqM: p.usableAreaSqM ?? null,
    documentedUse: p.documentedUse || '',
    buildingClass: p.buildingClass || '',
    wallMaterial: p.wallMaterial || '',
    heating: p.heating || '',
    elevator: p.elevator || '',
    security: p.security || '',
    parking: p.parking || '',
    // Блок о районе: инфраструктура, транспорт, окружение. Отдельно от description —
    // описание продаёт сам объект, а это про то, что вокруг него.
    locationDescription: p.locationDescription || '',
    // Кто сдаёт и обслуживает объект. Не застройщик: строит одна компания, сдаёт часто другая.
    managementCompany: p.managementCompany || '',

    // Земельный участок и стройка. Гектары участка держим отдельно от totalAreaSqM: это площадь
    // земли, а не продаваемая площадь пола, и делить её на доли нельзя.
    landAreaHectares: p.landAreaHectares ?? null,
    landPlotCode: p.landPlotCode || '',
    cadastralNumber: p.cadastralNumber || '',
    // Строительная готовность — независима от status, который про размещение.
    constructionStage:
      p.constructionStage && p.constructionStage !== 'unspecified' ? p.constructionStage : '',
    plannedCompletionDate: p.plannedCompletionDate || null,
    plannedCompletionPrecision: p.plannedCompletionPrecision || 'day',
    readinessPercent: p.readinessPercent ?? null,
    // Проверка Кадастра. null — «не проверяли», и это не то же самое, что «обременений нет».
    isFreeOfEncumbrances: p.isFreeOfEncumbrances ?? null,
    encumbranceCheckedAtUtc: p.encumbranceCheckedAtUtc || null,

    // Окно размещения. Даты — расписание: бэкенд сам открывает и закрывает продажи по ним.
    placementOpensAtUtc: p.placementOpensAtUtc || null,
    placementClosesAtUtc: p.placementClosesAtUtc || null,
    targetAmount: p.targetAmount ?? null,
    raisedAmount: p.raisedAmount ?? 0,
    // true и когда цели нет: выпуск, не поставивший цель, не может её не достичь.
    isTargetMet: p.isTargetMet !== false,
    placementExtensionCount: p.placementExtensionCount ?? 0,
    // Выпускаемая площадь: то, из чего нарезан выпуск, когда продаётся часть объекта.
    // Метраж доли бэкенд считает сам — здесь только показываем.
    offeredAreaSqM: p.offeredAreaSqM ?? null,
    // Периодичность выплат. 'unspecified' -> '' : «не задано» в форме это пустой select,
    // а не отдельный вариант, который админ мог бы выбрать осознанно.
    payoutFrequency:
      p.payoutFrequency && p.payoutFrequency !== 'unspecified' ? p.payoutFrequency : '',
    // Платит ли выпуск уже сейчас. Считает бэкенд: до ввода в эксплуатацию не платит,
    // какую бы периодичность ни завели.
    distributesYet: p.distributesYet === true,

    _source: 'api',
  };
}

// Backend KYC status (Pending|UnderReview|Approved|Rejected) -> dashboard status.
export function mapKycStatus(status) {
  switch (status) {
    case 'Approved':
      return 'Approved';
    case 'Rejected':
      return 'Failed';
    case 'UnderReview':
    case 'Pending':
      return 'Pending';
    case 'NotStarted':
      return 'NotStarted';
    default:
      return 'Pending';
  }
}

/**
 * Investor registry row (proposed backend DTO: user ⋈ kyc_profile) -> dashboard investor.
 * Defensive about missing fields so partial payloads still render. The backend is
 * phone-only, so `phone` stands in for the contact where the UI expects an email.
 */
export function mapInvestorFromApi(dto) {
  const phone = dto.phoneNumber || dto.phone || '';
  return {
    id: dto.id,
    name: dto.fullName || dto.name || phone || 'Без имени',
    email: dto.email || phone || '—',
    phone,
    walletAddress: dto.walletAddress || '',
    // status = null означает, что KYC даже не начинали. Отдельный статус, а не 'Pending':
    // «на проверке» — это заявка, которая ждёт решения, и оператору важно их различать.
    kycStatus: dto.status || dto.kycStatus
      ? mapKycStatus(dto.status || dto.kycStatus)
      : 'NotStarted',
    // Operator actions on a verification are addressed by PROFILE id, not user id.
    kycProfileId: dto.kycProfileId || null,
    amlRisk: dto.amlRisk || 'N/A',
    pepStatus: dto.pepStatus || 'N/A',
    verificationDate: (dto.verificationDate || dto.createdAtUtc || '').slice(0, 10),
    status: dto.blocked ? 'Blocked' : 'Active',
    nationalID: dto.documentNumber || dto.nationalID || '—',
    country: dto.nationality || dto.country || '—',
    // No holdings in the registry payload; kept empty so the UI's calculations are safe.
    holdings: Array.isArray(dto.holdings) ? dto.holdings : [],
    // Shares held across all issues (active investments) — sent by the backend registry.
    totalTokens: typeof dto.totalTokens === 'number' ? dto.totalTokens : null,
    _source: 'api',
  };
}

/**
 * Mapped dashboard property -> investment placement (offering).
 * The backend has no separate offering entity; each property IS an offering:
 * target = totalTokens×tokenPrice, raised = (totalTokens−available)×tokenPrice.
 */
export function mapPlacementFromProperty(p) {
  const tokenSupply = p.totalTokens ?? 0;
  const available = p.availableTokens ?? tokenSupply;
  const sold = Math.max(0, tokenSupply - available);
  const tokenPrice = p.tokenPrice ?? 0;
  return {
    id: `plc-${String(p.id).slice(0, 8)}`,
    propertyId: p.id,
    propertyName: p.name,
    tokenPrice,
    tokenSupply,
    targetAmount: tokenSupply * tokenPrice,
    raisedAmount: sold * tokenPrice,
    // coming_soon проходит как есть: раньше он сворачивался в draft, и сводка не могла его назвать.
    status:
      { active: 'active', archived: 'completed', coming_soon: 'coming_soon' }[p.status] ?? 'draft',
    investorsCount: 0, // not exposed by the API yet
    launchDate: '—',
    endDate: '—',
    currency: p.currency || 'KGS',
    description: p.description || `Публичное размещение долей объекта «${p.name}».`,
    _source: 'api',
  };
}

/**
 * Investment row for a property (proposed backend DTO) -> holder row for the object card.
 * Tokens are taken as-is, or derived from amount / tokenPrice when the backend omits them —
 * floored, never rounded, because a rounded-up count would report shares nobody placed.
 */
export function mapHolderFromInvestment(dto, property = {}) {
  const tokenPrice = property.tokenPrice;
  const tokens =
    dto.tokens ??
    (dto.amount != null && tokenPrice ? Math.floor(dto.amount / tokenPrice) : null);
  return {
    id: dto.id || dto.investorId || dto.userId || dto.investmentId,
    name: dto.fullName || dto.investorName || dto.name || dto.phoneNumber || dto.phone || 'Инвестор',
    walletAddress: dto.walletAddress || '',
    tokens,
    amount: dto.amount ?? null,
    currency: dto.currency || property.currency || 'KGS',
    // Backend may send the share directly; otherwise the UI derives it from tokens.
    sharePercent: dto.sharePercent ?? dto.share ?? null,
    status: dto.status || null,
    _source: 'api',
  };
}

/**
 * One row of an investor's portfolio (proposed GET /users/{id}/investments) -> holding.
 * Only Active investments count as "owned shares". Accepts a few likely field spellings
 * so a small backend naming difference doesn't blank the card.
 */
export function mapInvestorHoldingFromApi(dto) {
  return {
    propertyId: dto.propertyId || null,
    propertyName: dto.propertyName || dto.property?.name || 'Объект',
    tokensOwned: dto.tokenCount ?? dto.tokens ?? 0,
    amount: dto.amount ?? null,
    currency: dto.currency || 'KGS',
    // Share of the property the investor holds; null if the backend doesn't send it.
    sharePercent: dto.sharePercent ?? dto.share ?? null,
    status: dto.status || null,
  };
}

/**
 * Ban appeal (proposed GET /appeals) -> super-admin panel row.
 */
export function mapAppealFromApi(dto) {
  return {
    id: dto.id,
    username: dto.username || '—',
    fullName: dto.fullName || dto.username || '—',
    message: dto.message || '',
    createdAt: fmtTs(dto.createdAtUtc || dto.createdAt),
    _source: 'api',
  };
}

/**
 * Staff row (GET /admins) -> super-admin panel row.
 *
 * `role: 'admin'` — это тег ВИДА строки, по нему панель показывает управление паролем (у персонала
 * пароль есть, у инвестора нет). Настоящая роль лежит отдельно в `staffRole`: одно поле не может
 * значить и то, и другое, а различать администратора, бухгалтера и юриста в списке надо.
 */
export function mapAdminFromApi(dto) {
  return {
    id: dto.id || dto.userId,
    name: dto.fullName || dto.username || dto.name || 'Сотрудник',
    username: dto.username || '',
    email: dto.email || '',
    role: 'admin',
    // Admin | SuperAdmin | Finance | Auditor — как их называет бэкенд.
    staffRole: dto.role || 'Admin',
    status: dto.blocked ? 'Blocked' : 'Active',
    _source: 'api',
  };
}

/**
 * Realtor leaderboard row (proposed GET /realtors/stats) -> dashboard realtor.
 * `closedDeals` drives the ranking and tier; accepts a few likely field spellings.
 */
export function mapRealtorStatFromApi(dto) {
  return {
    id: dto.id || dto.userId || dto.realtorId,
    fullName: dto.fullName || dto.name || 'Риелтор',
    // Логин аккаунта: супер-админ по нему сбрасывает пароль и называет его человеку.
    username: dto.username || '',
    companyName: dto.companyName || dto.company || '',
    closedDeals: dto.closedDeals ?? dto.completedDeals ?? dto.succeededDeals ?? 0,
    totalDeals: dto.totalDeals ?? dto.dealsCount ?? null,
    // Banned by a super admin — drives the moderation status in the super-admin panel.
    status: dto.blocked ? 'Blocked' : 'Active',
    _source: 'api',
  };
}

// Backend ticket status (open|pending|closed) -> dashboard status (Open|Answered|Resolved).
// `open` = awaiting first support reply, `pending` = support answered / awaiting investor,
// `closed` = resolved. Priority has no backend counterpart — defaulted to Medium.
function mapTicketStatus(status) {
  switch ((status || '').toLowerCase()) {
    case 'closed':
      return 'Resolved';
    case 'pending':
      return 'Answered';
    case 'open':
    default:
      return 'Open';
  }
}

// Backend date-time (ISO) -> the "YYYY-MM-DD HH:MM:SS" the UI renders verbatim.
function fmtTs(iso) {
  return iso ? String(iso).replace('T', ' ').substring(0, 19) : '';
}

/**
 * TicketMessageDto (swagger) -> dashboard message. `author` is 'investor' | 'support'.
 */
export function mapTicketMessageFromApi(m, investorName = '') {
  const sender = m.author === 'support' ? 'support' : 'investor';
  return {
    id: m.id,
    sender,
    senderName:
      m.authorName || (sender === 'support' ? 'Поддержка ATRIA RWA' : investorName || 'Инвестор'),
    timestamp: fmtTs(m.createdAtUtc),
    text: m.body || '',
  };
}

/**
 * TicketDto (swagger) -> dashboard ticket. On the list route `messages` and `investor`
 * detail may be absent; those are filled in when a single ticket is fetched by id.
 * The backend is phone-only, so no email — the investor's full name stands in.
 */
export function mapTicketFromApi(t) {
  // A ticket may be opened by an investor or a realtor. The backend flags this via
  // `requesterRole`/`authorRole` (or a `realtor` object); default to investor.
  const rawRole = (t.requesterRole || t.authorRole || (t.realtor ? 'realtor' : 'investor'))
    .toString()
    .toLowerCase();
  const requesterRole = rawRole === 'realtor' ? 'realtor' : 'investor';
  const requesterName =
    requesterRole === 'realtor'
      ? t.realtor?.fullName || t.requesterName || 'Риелтор'
      : t.investor?.fullName || t.requesterName || 'Инвестор';
  const messages = Array.isArray(t.messages)
    ? t.messages.map((m) => mapTicketMessageFromApi(m, requesterName))
    : [];
  return {
    id: t.id,
    requesterRole,
    investorId: t.investor?.id || t.realtor?.id || null,
    investorName: requesterName,
    investorEmail: '—', // phone-only backend; no email on tickets
    subject: t.subject || '',
    category: t.category || '',
    // Объект, о котором вопрос. null — обращение про платформу, а не про конкретный выпуск:
    // по нему поддержка направляет тикет специалисту, который ведёт этот объект.
    propertyId: t.propertyId || null,
    priority: 'Medium', // not modelled on the backend; UI-only
    status: mapTicketStatus(t.status),
    createdAt: fmtTs(t.createdAtUtc),
    updatedAt: fmtTs(t.updatedAtUtc || t.createdAtUtc),
    messages,
    _source: 'api',
  };
}

// ---- Audit log ------------------------------------------------------------

// This is the ADMIN journal: it records what an administrator does in this panel, plus
// the ticket traffic they have to react to. Investor-side activity (referral deals,
// investments, payments, KYC vetting, DID/allowlist) belongs to other sections and is
// filtered out — an allowlist, so new backend event types never leak in on their own.
//
// `summary` is nullable and the backend does leave it empty for some rows, which would
// render as a blank line; these labels are the fallback. Server-composed copy still wins
// whenever it is present.
const AUDIT_EVENT_LABELS = {
  // 1. Objects: created, edited, announced as "coming soon", published.
  PropertyCreated: 'Объект создан',
  PropertyUpdated: 'Объект изменён',
  PropertyAnnounced: 'Объект помечен «Скоро в продаже»',
  PropertyPublished: 'Объект опубликован',
  PropertyUnannounced: 'Объект возвращён в черновики',
  PropertyCompleted: 'Объект закрыт (распродан)',
  PropertyPaused: 'Продажи приостановлены',
  PropertyResumed: 'Продажи возобновлены',

  // 2. Ticket arrived / ticket closed.
  TicketOpened: 'Поступил тикет',
  TicketClosed: 'Тикет закрыт',
  TicketReopened: 'Тикет переоткрыт',

  // 3. News / financial report published.
  PublicationPublished: 'Опубликована новость / финотчёт',
  PublicationRemoved: 'Публикация снята с ленты',
};

// Only these events belong in the admin journal.
const AUDIT_ALLOWED_EVENTS = new Set(Object.keys(AUDIT_EVENT_LABELS));

// Older rows still carry the raw domain-event class name ("TicketClosedEvent"); newer
// ones are already stripped. Normalize both to the bare action name.
export function normalizeEventType(eventType) {
  return String(eventType || '').replace(/Event$/, '');
}

// CamelCase -> "Camel case", so an unmapped event still reads as words, not a class name.
function humanizeEventType(eventType) {
  if (!eventType) return 'Системное событие';
  const words = String(eventType).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function auditEventLabel(eventType) {
  const name = normalizeEventType(eventType);
  return AUDIT_EVENT_LABELS[name] || humanizeEventType(name);
}

/**
 * AuditLogDto -> dashboard audit row.
 *
 * `actorName` is null for system-generated entries, and is NOT always an admin — a
 * ticket is opened by an investor, so the column is "Исполнитель", not "Администратор".
 * There is no IP address on the entry: the backend doesn't record one, so the UI must
 * not show a column for it (it used to display a hardcoded fake IP).
 */
// Which aggregate an event belongs to. Older rows put the event name in `entityType`
// ("DealCreated"), so the raw value can't be trusted for the entity filter — derive it
// from the action name instead.
const EVENT_ENTITY = [
  [/^Property/, 'Объекты'],
  [/^Ticket/, 'Тикеты'],
  [/^Publication/, 'Публикации'],
];

function auditEntityType(a) {
  const name = normalizeEventType(a.eventType);
  return EVENT_ENTITY.find(([re]) => re.test(name))?.[1] || '';
}

export function mapAuditLogFromApi(a) {
  return {
    id: a.id,
    timestamp: fmtTs(a.occurredOnUtc),
    adminName: a.actorName || 'Система',
    // Server-composed Russian copy when present; a readable event name otherwise, so
    // the journal never shows an empty description.
    details: a.summary?.trim() || auditEventLabel(a.eventType),
    status: (a.severity || 'success').toUpperCase(), // SUCCESS | WARNING | ALERT
    entityType: auditEntityType(a),
    // Kept for filtering/search only, never displayed as a column.
    eventType: normalizeEventType(a.eventType),
    // The affected user (ban/appeal target). The backend's summary carries only the role
    // ("(Realtor)"), so the super-admin panel resolves this id to a name.
    entityId: a.entityId || null,
    _source: 'api',
  };
}

/**
 * Does this entry belong in the admin journal?
 * Only admin-panel actions (object lifecycle, ticket traffic, publications). Everything
 * else the backend records — referral deals, investments, payments, KYC vetting, DID —
 * is investor-side activity and is excluded.
 */
export function isAdminAuditEntry(a) {
  return AUDIT_ALLOWED_EVENTS.has(normalizeEventType(a.eventType));
}

// ---- Publications ---------------------------------------------------------
// Backend enum (snake_case) <-> the labels the dashboard's PUB_TYPES use.

const PUB_TYPE_FROM_API = {
  financial_report: 'Financial Report',
  news_release: 'News Release',
  valuation_audit: 'Valuation Audit',
  general_news: 'General News',
};

const PUB_TYPE_TO_API = Object.fromEntries(
  Object.entries(PUB_TYPE_FROM_API).map(([api, ui]) => [ui, api])
);

export function mapPublicationTypeToApi(uiType) {
  return PUB_TYPE_TO_API[uiType] || 'general_news';
}

/**
 * PublicationDto -> dashboard publication.
 * `propertyId` is null for general (object-less) news; the UI already renders those
 * as "Общая публикация", so the null is passed through rather than defaulted.
 */
export function mapPublicationFromApi(p) {
  return {
    id: p.id,
    title: p.title || '',
    // The UI calls the message text `summary` and renders it whitespace-preserved.
    summary: p.body || '',
    // Feed cards show a plain date; publishedAtUtc is the sort key on the backend.
    date: (p.publishedAtUtc || p.createdAtUtc || '').slice(0, 10),
    propertyId: p.propertyId || null,
    propertyName: p.propertyName || null,
    type: PUB_TYPE_FROM_API[p.type] || p.type || 'General News',
    status: p.status === 'draft' ? 'Draft' : 'Published',
    _source: 'api',
  };
}

/**
 * Dashboard publish-form data -> CreatePublicationRequest.
 * An empty propertyId means "general news" and must go over the wire as null.
 */
export function mapPublicationToCreateRequest({ type, title, summary, propertyId }) {
  return {
    type: mapPublicationTypeToApi(type),
    title: title.trim(),
    body: summary.trim(),
    propertyId: propertyId || null,
  };
}

/**
 * Dashboard create-form data -> CreatePropertyRequest (swagger).
 * Only the fields the backend accepts are sent.
 */
/**
 * Standalone property form -> POST /properties body. Kept for issues that are NOT a unit of a
 * building; the admin create form builds units with mapUnitToCreateRequest instead.
 */
export function mapPropertyToCreateRequest(form) {
  const tokenPrice = Number(form.tokenPrice ?? 0);
  const totalTokens = wholeTokens(form.totalTokens);
  const minPurchaseTokens = Math.min(minPurchaseTokensFrom(form), totalTokens || 1);
  // Backend requires totalValue > 0; default it to price × supply when not given.
  const totalValue = Number(form.totalValue ?? form.currentValuation ?? tokenPrice * totalTokens);
  return {
    name: form.name,
    description: form.description || null,
    address: form.address || null,
    totalValue,
    tokenPrice,
    totalTokens,
    minPurchaseTokens,
    currency: form.currency || 'KGS',
    // Descriptive characteristics (optional) — now persisted by the backend.
    propertyType: form.type || null,
    city: form.city || null,
    yearBuilt: form.completionYear != null && form.completionYear !== '' ? Number(form.completionYear) : null,
    developer: form.developer || null,
    floors: form.floors != null && form.floors !== '' ? Number(form.floors) : null,
    // Unit fields — sent only when the form is creating a unit of a building.
    buildingId: form.buildingId || null,
    unitType: form.unitType || null,
    unitNumber: form.unitNumber || null,
    floorNumber: numOrNull(form.floorNumber),
    ...parkingFields(form),
    roomCount: numOrNull(form.roomCount),
    totalAreaSqM: numOrNull(form.totalAreaSqM),
    rooms: mapRoomsToApi(form.rooms),
    // Участок, кадастр и стройка — тем же хелпером, что и в помещениях: два списка полей
    // разошлись бы при первой же правке.
    ...landAndCadastreFields(form),
    payoutFrequency: form.payoutFrequency || null,
    ...encumbranceFields(form),
    ...characteristicFields(form),
  };
}

// Empty strings from number inputs must go to the wire as null, not NaN or 0.
function numOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Количество токенов, приведённое к целому. Токен неделим (decimals() = 0 на контракте), и
 * бэкенд отклонит дробный выпуск — но отклонит уже после отправки формы, сообщением про
 * валидацию. Отсекаем здесь, чтобы поле в админке и то, что уходит на сервер, были одним
 * числом. Отсекаем ВНИЗ: выпуск, округлённый вверх, не влез бы в TOKEN_MAX_SUPPLY контракта.
 */
function wholeTokens(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * Минимальный вход в долях — из того, что ввёл админ: либо количество токенов, либо сумму денег.
 *
 * Бэк принимает только minPurchaseTokens (целое): контракт знает доли, а не деньги, и
 * MinPurchaseAmount на нём — производная (доли × цена). Поэтому денежный режим существует лишь как
 * способ ввода, и перевод живёт здесь, в маппере, а не в компоненте формы — так ни один вызов
 * не сможет случайно отправить сумму вместо долей.
 *
 * Округление ВВЕРХ: порог «не меньше 5000 сом» при цене 1200 — это 5 токенов (6000), а не 4 (4800),
 * иначе заявленный минимум не собирается.
 */
export function minPurchaseTokensFrom(source) {
  if (source?.minPurchaseMode !== 'amount') {
    return Math.max(1, wholeTokens(source?.minPurchaseTokens, 1));
  }

  const price = Number(source?.tokenPrice);
  const amount = Number(source?.minPurchaseAmount);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(amount) || amount <= 0) return 1;

  // Допуск перед ceil: 6000 / 1200 может дать 5.000000000000001, и голый ceil поднял бы
  // ровно сходящийся порог до лишней доли.
  return Math.max(1, Math.ceil(Math.round((amount / price) * 1e6) / 1e6));
}

// Room breakdown rows -> API shape. Blank rows (the admin added a line and left it empty) are
// dropped so they never fail validation; `null` means "no breakdown sent at all".
function mapRoomsToApi(rooms) {
  if (!Array.isArray(rooms)) return null;
  const rows = rooms
    .filter((r) => (r?.name || '').trim() && numOrNull(r?.areaSqM) > 0)
    .map((r) => ({ name: r.name.trim(), areaSqM: Number(r.areaSqM) }));
  return rows.length ? rows : null;
}

/** Building form -> POST /buildings body. The building carries no economics. */
export function mapBuildingToCreateRequest(form) {
  const underConstruction = form.buildStatus === 'under_construction';
  return {
    name: form.name,
    description: form.description || null,
    address: form.address || null,
    city: form.city || null,
    developer: form.developer || null,
    // У строящегося здания года постройки нет: поле скрыто, и значение по умолчанию не должно уйти.
    yearBuilt: underConstruction ? null : numOrNull(form.completionYear),
    floors: numOrNull(form.floors),
    buildingType: form.type || null,
    totalAreaSqM: numOrNull(form.buildingTotalAreaSqM),
    constructionStage: buildingStageToApi(form),
    plannedCompletionDate: underConstruction ? form.plannedCompletionDate || null : null,
    plannedCompletionPrecision: underConstruction ? form.plannedCompletionPrecision || null : null,
    hasElevator: !!form.hasElevator,
    hasHeating: !!form.hasHeating,
    hasSecurity: !!form.hasSecurity,
    hasParking: !!form.hasParking,
    ...encumbranceFields(form),
  };
}

/**
 * Правка здания -> PATCH /buildings/{id}. Те же поля, что и при регистрации: разойдись два
 * списка — поле, заведённое при создании, молча терялось бы при правке.
 */
export function mapBuildingToUpdateRequest(form) {
  return mapBuildingToCreateRequest(form);
}

/** Построено / строится — как это выбирает админ при регистрации здания. */
export const BUILD_STATUSES = [
  { value: 'built', label: 'Построено' },
  { value: 'under_construction', label: 'Строится' },
];

/** Галочки здания. Отмечено — есть (или предусмотрено проектом); не отмечено — не указано. */
export const BUILDING_AMENITIES = [
  { key: 'hasElevator', label: 'Лифт', field: 'elevator' },
  { key: 'hasHeating', label: 'Отопление', field: 'heating' },
  { key: 'hasSecurity', label: 'Охрана', field: 'security' },
  { key: 'hasParking', label: 'Парковка', field: 'parking' },
];

/**
 * Стадия здания для бэкенда. «Строится» без выбранной стадии уходит как under_construction:
 * здание отмечено строящимся, и это уже ответ, а не пропуск.
 */
function buildingStageToApi(building) {
  if (building?.buildStatus === 'built') return 'commissioned';
  if (building?.buildStatus === 'under_construction') return building.constructionStage || 'under_construction';
  return null;
}

/**
 * Что помещение наследует у здания: стадию и срок ввода, галочки (лифт, отопление, охрана,
 * парковка) и проверку Кадастра. Только там, где у самого помещения ничего не указано — своё
 * значение помещения всегда главнее. Витрины читают эти поля с помещения, поэтому без
 * наследования заведённое на здании до инвестора бы не дошло.
 */
function inheritFromBuilding(fields, unit, building) {
  if (!building) return fields;
  const out = { ...fields };

  if (!out.constructionStage) out.constructionStage = buildingStageToApi(building);
  if (!out.plannedCompletionDate && building.buildStatus === 'under_construction' && building.plannedCompletionDate) {
    out.plannedCompletionDate = building.plannedCompletionDate;
    out.plannedCompletionPrecision = building.plannedCompletionPrecision || null;
  }

  const amenityText = building.buildStatus === 'under_construction' ? 'Предусмотрено проектом' : 'Есть';
  for (const { key, field } of BUILDING_AMENITIES) {
    if (!out[field] && building[key]) out[field] = amenityText;
  }

  if (out.isFreeOfEncumbrances == null) Object.assign(out, encumbranceFields(building));
  return out;
}

/**
 * One unit of the create form -> POST /properties body. Economics are per unit: the admin types a
 * token price and a supply for every apartment and garage separately.
 */
export function mapUnitToCreateRequest(unit, building, buildingId) {
  const tokenPrice = Number(unit.tokenPrice ?? 0);
  const totalTokens = wholeTokens(unit.totalTokens);
  const minPurchaseTokens = Math.min(minPurchaseTokensFrom(unit), totalTokens || 1);
  return {
    name: unit.name || unitFallbackName(unit),
    description: unit.description || null,
    address: building?.address || null,
    totalValue: Number(unit.totalValue || tokenPrice * totalTokens),
    tokenPrice,
    totalTokens,
    minPurchaseTokens,
    currency: unit.currency || building?.currency || 'KGS',
    // Тип помещения, а не тип здания: гараж в жилом доме — не «жилая недвижимость».
    propertyType: propertyTypeOfUnit(unit.unitType, building?.type),
    city: building?.city || null,
    // Строящееся здание года постройки не имеет — не наследуем скрытое значение формы.
    yearBuilt: building?.buildStatus === 'under_construction' ? null : numOrNull(building?.completionYear),
    developer: building?.developer || null,
    floors: numOrNull(building?.floors),
    buildingId,
    unitType: unit.unitType || 'apartment',
    unitNumber: unit.unitNumber || null,
    floorNumber: numOrNull(unit.floorNumber),
    ...parkingFields(unit),
    roomCount: numOrNull(unit.roomCount),
    totalAreaSqM: numOrNull(unit.totalAreaSqM),
    rooms: mapRoomsToApi(unit.rooms),
    payoutFrequency: unit.payoutFrequency || null,
    // Характеристики помещения берём с помещения, а не со здания: полезная площадь и назначение
    // по документам у гаража свои. Пустое у помещения добирается со здания.
    ...inheritFromBuilding(
      { ...characteristicFields(unit), ...landAndCadastreFields(unit), ...encumbranceFields(unit) },
      unit, building),
  };
}

/**
 * Section / row / spot of a garage or parking space. Kept as free text — a section is "B" as often
 * as it is "2". Sent as null for anything that is not parking so switching the type clears a value
 * typed by mistake instead of leaving it stuck on the record.
 */
function parkingFields(unit) {
  const parking = isParkingUnitType(unit.unitType);
  const text = (v) => (parking && v != null && String(v).trim() !== '' ? String(v).trim() : null);
  return { section: text(unit.section), row: text(unit.row), spot: text(unit.spot) };
}

/** Виды документов — те же значения, что понимает бэкенд. */
export const DOCUMENT_CATEGORIES = [
  { value: 'legal', label: 'Юридический' },
  { value: 'technical_passport', label: 'Техпаспорт и кадастр' },
  { value: 'valuation', label: 'Оценка' },
  { value: 'collateral', label: 'Залог' },
  { value: 'construction_schedule', label: 'График работ' },
  { value: 'layout', label: 'Планировки' },
];

/** Подпись вида документа. 'unspecified' и незнакомые значения — без подписи. */
export const DOCUMENT_CATEGORY_LABELS = Object.fromEntries(
  DOCUMENT_CATEGORIES.map(({ value, label }) => [value, label]),
);

/** Периодичность выплат — те же значения, что понимает бэкенд. */
export const PAYOUT_FREQUENCIES = [
  { value: '', label: 'Не задана' },
  { value: 'monthly', label: 'Ежемесячно' },
  { value: 'quarterly', label: 'Ежеквартально' },
  { value: 'annually', label: 'Раз в год' },
  // Отдельный осознанный ответ, а не отсутствие ответа: выпуск, который не платит вообще.
  { value: 'none', label: 'Не платит' },
];

/**
 * Форма окна размещения -> POST /properties/{id}/placement.
 *
 * Пустые поля не отправляем вовсе: бэкенд трактует отсутствующее поле как «не менять», и
 * пустая дата в форме не должна стирать уже назначенное расписание. Выпускаемую площадь
 * бэкенд замораживает после первой же проданной доли — форма это учитывает и блокирует поле.
 */
export function mapPlacementToRequest(form) {
  const body = {};
  if (form.opensAtUtc) body.opensAtUtc = new Date(form.opensAtUtc).toISOString();
  if (form.closesAtUtc) body.closesAtUtc = new Date(form.closesAtUtc).toISOString();
  const target = numOrNull(form.targetAmount);
  if (target != null) body.targetAmount = target;
  const offered = numOrNull(form.offeredAreaSqM);
  if (offered != null) body.offeredAreaSqM = offered;
  return body;
}

/**
 * Результат проверки Кадастра на обременения и аресты.
 *
 * Бэкенд применяет проверку только когда пришли ОБА поля — флаг и дата, поэтому дату проставляем
 * сами в момент, когда админ отметил результат, а не оставляем на его усмотрение. Пока флаг не
 * выставлен (null), не шлём ничего: «не проверяли» и «обременений нет» — разные состояния, и
 * молчание формы не должно превращаться в утверждение, что объект чист.
 */
function encumbranceFields(form) {
  if (form.isFreeOfEncumbrances !== true && form.isFreeOfEncumbrances !== false) return {};
  return {
    isFreeOfEncumbrances: form.isFreeOfEncumbrances,
    encumbranceCheckedAtUtc: form.encumbranceCheckedAtUtc || new Date().toISOString(),
  };
}

/**
 * Описательные характеристики объекта (Блок А запроса по объекту): полезная площадь, назначение
 * по документам, класс, материал, отопление, лифт, охрана, парковка.
 *
 * Одна функция на создание и на редактирование: разойдись эти два списка, поле, заводимое при
 * создании, молча терялось бы при первом же «Изменить». Пустая строка уходит как null — бэкенд
 * трактует null как «не трогать», и затирать уже введённое пустым полем формы нельзя.
 */
function characteristicFields(form) {
  const text = (v) => (v != null && String(v).trim() !== '' ? String(v).trim() : null);
  return {
    usableAreaSqM: numOrNull(form.usableAreaSqM),
    documentedUse: text(form.documentedUse),
    buildingClass: text(form.buildingClass),
    wallMaterial: text(form.wallMaterial),
    heating: text(form.heating),
    elevator: text(form.elevator),
    security: text(form.security),
    parking: text(form.parking),
    locationDescription: text(form.locationDescription),
    managementCompany: text(form.managementCompany),
  };
}

/**
 * Участок, кадастр и строительная готовность — то, чем объект опознаётся и сверяется с Кадастром.
 *
 * Идентификационный код участка и кадастровый номер держатся раздельно намеренно: у участка есть
 * код, у построенного объекта — номер, и у выпуска на земле под проектированием есть только
 * первое. Слить их в одно поле значит потерять, о чём именно идёт речь.
 *
 * Гектары не смешиваются с `totalAreaSqM`: это площадь земли, а не продаваемая площадь пола, и
 * делить её на доли нельзя.
 */
function landAndCadastreFields(form) {
  const text = (v) => (v != null && String(v).trim() !== '' ? String(v).trim() : null);
  return {
    landAreaHectares: numOrNull(form.landAreaHectares),
    landPlotCode: text(form.landPlotCode),
    cadastralNumber: text(form.cadastralNumber),
    constructionStage: form.constructionStage || null,
    plannedCompletionDate: form.plannedCompletionDate || null,
    plannedCompletionPrecision: form.plannedCompletionPrecision || null,
    readinessPercent: numOrNull(form.readinessPercent),
  };
}

/** Garage / parking space — located by section-row-spot rather than by rooms. */
export function isParkingUnitType(unitType) {
  return unitType === 'garage' || unitType === 'parking_space';
}

/** "B-12-125" for display. Em dash when the parking address was never filled in. */
export function formatParkingSpot({ section, row, spot } = {}) {
  const parts = [section, row, spot].map((v) => (v == null ? '' : String(v).trim()));
  return parts.some(Boolean) ? parts.map((v) => v || '?').join('-') : '—';
}

/** PATCH /properties/{id} body for a unit's descriptive + unit fields. */
export function mapUnitToUpdateRequest(unit) {
  return {
    name: unit.name || null,
    description: unit.description || null,
    unitType: unit.unitType || null,
    // Пересчитывается на каждом сохранении: так помещение, заведённое до этой правки с типом
    // здания (гараж как «жилая недвижимость»), чинится обычным «Изменить», а смена типа помещения
    // не оставляет за собой прежний вид недвижимости.
    propertyType: propertyTypeOfUnit(unit.unitType, unit.type),
    unitNumber: unit.unitNumber || null,
    floorNumber: numOrNull(unit.floorNumber),
    ...parkingFields(unit),
    roomCount: numOrNull(unit.roomCount),
    totalAreaSqM: numOrNull(unit.totalAreaSqM),
    // Always sent on edit: the admin edits the breakdown as one table, and an empty table means
    // "clear it" — which is [] on the wire, not null.
    rooms: (mapRoomsToApi(unit.rooms) || []),
    payoutFrequency: unit.payoutFrequency || null,
    ...encumbranceFields(unit),
    ...characteristicFields(unit),
    ...landAndCadastreFields(unit),
    ...issueTermsFields(unit),
  };
}

/**
 * Условия выпуска — только пока бэкенд разрешает их менять (черновик или «скоро», ничего не
 * продано). После открытия продаж не шлём вовсе: это условия, на которых уже покупают, и
 * сервер ответил бы 400 на всё сохранение, а не только на эти поля.
 */
function issueTermsFields(unit) {
  if (!unit.issueTermsEditable) return {};
  const tokenPrice = numOrNull(unit.tokenPrice);
  const totalTokens = unit.totalTokens === '' || unit.totalTokens == null ? null : wholeTokens(unit.totalTokens);
  return {
    tokenPrice,
    totalTokens,
    totalValue: numOrNull(unit.totalValue) ?? (tokenPrice && totalTokens ? tokenPrice * totalTokens : null),
    minPurchaseTokens: minPurchaseTokensFrom(unit),
  };
}

/** Naming fallback so a unit never reaches the backend with an empty (rejected) name. */
function unitFallbackName(unit) {
  const kind = UNIT_TYPE_LABELS[unit.unitType] || 'Помещение';
  const rooms = unit.roomCount ? `${unit.roomCount}-комнатный ` : '';
  return `${rooms}${kind}${unit.unitNumber ? ` №${unit.unitNumber}` : ''}`.trim();
}

/** Wire unit types -> Russian labels used across the admin UI. */
export const UNIT_TYPE_LABELS = {
  apartment: 'Квартира',
  garage: 'Гараж',
  parking_space: 'Парковочное место',
  commercial: 'Коммерческое помещение',
  // Кладовая и «Помещение» убраны из выбора при заведении (см. UNIT_KINDS), но подписи остаются:
  // типы есть на бэкенде, и записи с ними, заведённые раньше, должны отображаться под своим
  // именем, а не пустой строкой.
  storage: 'Кладовая',
  other: 'Помещение',
  land_plot: 'Земельный участок',
};

/**
 * Стадия строительства. Отдельно от статуса размещения: выпуск может быть открыт, пока на
 * участке ещё только проект — именно так устроен первый объект.
 */
export const CONSTRUCTION_STAGE_LABELS = {
  land_only: 'Земельный участок',
  design: 'Проектирование',
  under_construction: 'Строительство',
  commissioned: 'Введён в эксплуатацию',
};

/**
 * Насколько точно застройщик назвал срок ввода. «4 квартал 2027» хранится какой-то датой, но
 * показывать её как «31.12.2027» значит обещать инвестору точность, которой никто не давал.
 */
export const COMPLETION_PRECISIONS = [
  { value: 'day', label: 'Точная дата' },
  { value: 'month', label: 'Месяц' },
  { value: 'quarter', label: 'Квартал' },
  { value: 'year', label: 'Год' },
];

const QUARTERS = ['I', 'II', 'III', 'IV'];

/** Плановый ввод с той точностью, с какой его назвали. null — даты нет или она нечитаема. */
export function formatPlannedCompletion(value, precision) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  // UTC: дата приходит полуночью UTC, и в западном поясе 1 октября иначе стало бы III кварталом.
  const year = d.getUTCFullYear();
  switch (precision) {
    case 'year': return String(year);
    case 'quarter': return `${QUARTERS[Math.floor(d.getUTCMonth() / 3)]} квартал ${year}`;
    case 'month': return d.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    default: return d.toLocaleDateString('ru-RU', { timeZone: 'UTC' });
  }
}

/**
 * Три вида помещений, как их называет админ, и типы бэкенда за каждым.
 *
 * Бэкенд различает шесть типов (UnitType), и это правильно — гараж и парковочное место
 * оформляются по-разному. Но заводя помещение, админ думает тремя категориями: `buttonLabel` —
 * подпись кнопки, `defaultType` — что она заводит, `types` — какие типы этого вида вообще
 * выбираются. Список «Тип помещения» строится отсюда же плоско, поэтому его порядок всегда
 * совпадает с порядком кнопок.
 *
 * Здесь перечислено только то, что админ заводит РУКАМИ. `storage` и `other` в списке нет
 * намеренно — кладовую и безымянное «помещение» через эту форму не заводят. Типы при этом живы на
 * бэкенде и в UNIT_TYPE_LABELS, поэтому запись с ними, заведённая раньше или другим путём,
 * читается и подписывается как прежде.
 */
/**
 * «Тип недвижимости» самого помещения — жилая она или коммерческая.
 *
 * Раньше сюда копировался тип ЗДАНИЯ, и гараж в жилом доме приезжал на сайт как «Жилая
 * недвижимость». Поле PropertyType лежит на помещении, а не на здании, то есть описывать должно
 * именно помещение: гараж, паркинг и коммерция жилыми не являются, в каком бы доме они ни стояли.
 */
export function propertyTypeOfUnit(unitType, buildingType) {
  if (unitType === 'apartment') return 'Жилая недвижимость';
  // Офис в бизнес-центре в каталоге — «Бизнес-центр»: так его и ищут.
  if (unitType === 'commercial' && buildingType === 'Бизнес-центр') return 'Бизнес-центр';
  if (unitType === 'commercial' || isParkingUnitType(unitType)) return 'Коммерческая недвижимость';
  if (unitType === 'land_plot') return 'Земельный участок';
  // Кладовая и прочее: своего однозначного вида нет — оставляем тип здания, как было.
  return buildingType || null;
}

export const UNIT_KINDS = [
  {
    id: 'residential',
    buttonLabel: 'Жилое помещение',
    defaultType: 'apartment',
    types: ['apartment'],
  },
  {
    id: 'commercial',
    buttonLabel: 'Коммерческое',
    defaultType: 'commercial',
    types: ['commercial'],
  },
  {
    id: 'parking',
    buttonLabel: 'Гараж / Паркинг',
    defaultType: 'garage',
    types: ['garage', 'parking_space'],
  },
];

/** API BuildingDto -> UI shape. `units` are mapped with the property mapper. */
export function mapBuildingFromApi(b) {
  const images = Array.isArray(b.images)
    ? b.images.map((img) => (typeof img === 'string' ? img : img?.url)).filter(Boolean)
    : [];
  return {
    id: b.id,
    name: b.name,
    description: b.description || '',
    address: b.address || '',
    city: b.city || '',
    developer: b.developer || '',
    completionYear: b.yearBuilt ?? null,
    floors: b.floors ?? null,
    type: b.buildingType || '',
    // Состояние здания — в той же форме, что и в форме регистрации: из него помещения,
    // доводимые в здание позже, наследуют стадию, срок, галочки и проверку Кадастра.
    buildStatus: b.constructionStage === 'commissioned'
      ? 'built'
      : ['land_only', 'design', 'under_construction'].includes(b.constructionStage) ? 'under_construction' : '',
    constructionStage: b.constructionStage && b.constructionStage !== 'commissioned' && b.constructionStage !== 'unspecified'
      ? b.constructionStage : '',
    plannedCompletionDate: (b.plannedCompletionDate || '').slice(0, 10),
    plannedCompletionPrecision: b.plannedCompletionPrecision || 'day',
    buildingTotalAreaSqM: b.totalAreaSqM ?? null,
    hasElevator: b.hasElevator === true,
    hasHeating: b.hasHeating === true,
    hasSecurity: b.hasSecurity === true,
    hasParking: b.hasParking === true,
    isFreeOfEncumbrances: b.isFreeOfEncumbrances ?? null,
    encumbranceCheckedAtUtc: b.encumbranceCheckedAtUtc || null,
    // Можно ли ещё править здание: все помещения в черновике или «скоро». Решает бэкенд.
    isEditable: b.isEditable === true,
    images,
    image: images[0] || PLACEHOLDER_IMAGE,
    unitCount: b.unitCount ?? (Array.isArray(b.units) ? b.units.length : 0),
    units: Array.isArray(b.units) ? b.units.map(mapPropertyFromApi) : [],
    _source: 'api',
  };
}
