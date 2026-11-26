import React, { useState, useEffect, useRef, useMemo } from 'react';
import api from '../api';
import TokenContractPanel from './TokenContractPanel';
import { suggestAddresses } from '../api/address';
import {
  mapHolderFromInvestment,
  mapPropertyFromApi,
  mapBuildingFromApi,
  mapBuildingToCreateRequest,
  mapBuildingToUpdateRequest,
  mapUnitToCreateRequest,
  mapUnitToUpdateRequest,
  UNIT_TYPE_LABELS,
  UNIT_KINDS,
  isParkingUnitType,
  formatParkingSpot,
} from '../api/mappers';
import {
  UnitCard,
  RoomBreakdown,
  newUnit,
  // Те же таблицы, что и в карточке помещения: два списка полей разошлись бы при первой же
  // правке, и объект, заведённый через один экран, редактировался бы через другой с потерей поля.
  CHARACTERISTIC_FIELDS as PROPERTY_CHARACTERISTICS,
  ENCUMBRANCE_CHOICES as ENCUMBRANCE_STATES,
  LOCATION_MAX_LENGTH,
} from './UnitEditor';
import {
  PAYOUT_FREQUENCIES as PAYOUT_FREQUENCY_OPTIONS,
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_LABELS,
  CONSTRUCTION_STAGE_LABELS,
  COMPLETION_PRECISIONS,
  BUILD_STATUSES,
  BUILDING_AMENITIES,
} from '../api/mappers';
import PlacementPanel from './PlacementPanel';
import { safeUrl } from '../utils';
import {
  Building, 
  MapPin, 
  Calendar, 
  DollarSign, 
  FileText, 
  ShieldAlert, 
  Plus, 
  Edit3, 
  Archive, 
  CheckCircle, 
  FileCheck, 
  Trash2, 
  Upload, 
  ExternalLink,
  BookOpen,
  Eye,
  TrendingUp,
  Award,
  RefreshCw,
  Rocket,
  Megaphone,
  Undo2,
  Play,
  Pause,
  ChevronDown
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// Max photos allowed per property on the create form.
const MAX_IMAGES = 10;

// Подпись к рендеру по умолчанию: на сайте рендер строящегося объекта без пометки читается как
// фотография готового здания.
const RENDER_CAPTION = 'Визуализация из проектной документации, не фотография.';

// Строящийся объект фотографировать нечего — по умолчанию считаем загружаемые картинки рендерами.
// Админ может снять галочку, если это реальные фото стройки.
const imagesAreRenders = (formData) =>
  formData.imagesAreRenders ?? formData.buildStatus === 'under_construction';

// { kind, caption } для пачки загружаемых картинок формы.
const imageMeta = (formData) =>
  imagesAreRenders(formData) ? { kind: 'render', caption: RENDER_CAPTION } : { kind: 'photo' };

// Dashboard property status -> human label (RU). Mirrors the public-site buckets.
// Города и области Кыргызстана для подсказки в поле «Город». По нему же сужаются подсказки адреса.
const KG_CITIES = [
  'Бишкек', 'Ош', 'Джалал-Абад', 'Каракол', 'Токмок', 'Кара-Балта', 'Нарын', 'Талас', 'Баткен',
  'Узген', 'Балыкчы', 'Чолпон-Ата', 'Кара-Суу', 'Кызыл-Кия', 'Майлуу-Суу', 'Таш-Кумыр', 'Кант',
  'Кемин', 'Кочкор-Ата', 'Сулюкта', 'Исфана', 'Кадамжай', 'Ноокат', 'Токтогул', 'Кара-Куль',
  'Чуйская область', 'Иссык-Кульская область', 'Ошская область', 'Джалал-Абадская область',
  'Нарынская область', 'Таласская область', 'Баткенская область',
];

const STATUS_LABELS = {
  draft: 'Черновик',
  coming_soon: 'Скоро в продаже',
  active: 'Открыт к покупке',
  archived: 'Распродан',
};

// Re-encode an image to WebP with light compression (quality 0.85 → ≤~15% quality loss),
// optionally downscaling very large photos, to keep uploads small and avoid HTTP 413.
// Returns a WebP Blob; falls back to the original file on any error.
function compressImage(file, maxDim = 2048, quality = 0.85) {
  return new Promise((resolve) => {
    if (!file || !file.type || !file.type.startsWith('image/')) return resolve(file);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          // Some browsers ignore webp and return png; only accept a real webp result.
          if (blob && blob.type === 'image/webp') resolve(blob);
          else resolve(file);
        },
        'image/webp',
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

// Formats an amount already expressed in its own currency (no FX conversion), unlike
// utils.formatVal. Backend token prices are native.
// Количество долей — всегда целое: токен неделим (decimals() = 0 на контракте). Дробных
// разрядов здесь быть не может, и показывать их значило бы обещать делимость, которой нет.
function formatTokens(count) {
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 0,
  }).format(Number(count) || 0);
}

function formatMoney(amount, currencyCode = 'KGS') {
  if (amount === null || amount === undefined || isNaN(amount)) return '—';
  const n = Number(amount).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  if (currencyCode === 'KGS') return `${n} с`;
  return `${n} ${currencyCode}`;
}

/**
 * Текст ошибки сохранения: на каком шаге упало и что ответил сервер.
 *
 * Раньше любой 409 подписывался как «конфликт в AddPropertyImageCommand», хотя сервер отдаёт 409
 * и на любую ошибку записи в базу — например, слишком длинное значение поля. Подпись указывала
 * не туда, куда надо смотреть. Теперь видно шаг, ответ сервера и correlationId для поиска в логах.
 */
function describeSaveError(err, step, fallback) {
  const status = err?.status;
  const reason =
    status === 401 ? 'нужен вход администратора (нет или просрочен токен)'
      : status === 403 ? 'недостаточно прав (нужна роль Admin)'
        : status === 413 ? 'файл слишком большой для сервера — уменьшите его или поднимите client_max_body_size в nginx'
          : (err?.problem?.detail || err?.problem?.title || err?.message || fallback);
  const where = step ? ` Шаг: ${step.replace(/…$/, '')}.` : '';
  const code = status ? ` [${status}]` : '';
  const trace = err?.correlationId ? ` correlationId: ${err.correlationId}` : '';
  return `${reason}${code}.${where}${trace}`;
}

export default function PropertiesList({
  properties,
  setProperties,
  onRefreshProperties,
  documents,
  setDocuments,
  investors,
  currency = 'KGS',
  onAddLog
}) {
  // Saving state for the create-on-backend flow (create + image uploads).
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  // Units (apartments, garages) being registered inside the building on the create form. Each one
  // becomes its own property on the backend, with its own token issue.
  const [formUnits, setFormUnits] = useState([]);
  // Progress line while the create flow walks building -> photos -> unit 1 -> unit 2 -> …
  const [saveProgress, setSaveProgress] = useState('');
  // Последний шаг сохранения — чтобы в ошибке было видно, ГДЕ упало, а не только код ответа.
  const saveStepRef = useRef('');
  const reportProgress = (text) => {
    if (text) saveStepRef.current = text;
    setSaveProgress(text);
  };
  // Every building (ЖК / здание) from GET /buildings. The list groups units under their building,
  // so we need the whole DTO here, not just the name: GET /properties carries only buildingId.
  const [buildings, setBuildings] = useState([]);
  // Buildings collapsed by the admin. Default is expanded, so a freshly registered object is visible.
  const [collapsedBuildings, setCollapsedBuildings] = useState(() => new Set());
  // Last failed lifecycle action (announce / publish / …). These used to land in the audit log only,
  // which reads as "the button does nothing" — the reason has to be on screen.
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  // Building whose own card is open. The building is the object a brochure is built from, so it
  // needs a card of its own — not just a header above its units.
  const [selectedBuilding, setSelectedBuilding] = useState(null);
  const [buildingImgIndex, setBuildingImgIndex] = useState(0);
  const [selectedProp, setSelectedProp] = useState(null);
  const [activeImgIndex, setActiveImgIndex] = useState(0);
  // Real investor shares for the opened property (from backend). null = not loaded → demo fallback.
  const [holders, setHolders] = useState(null);
  const [holdersLoading, setHoldersLoading] = useState(false);
  const [holdersError, setHoldersError] = useState('');
  const [activeSubTab, setActiveSubTab] = useState('info'); // info, docs, collateral, news, holders
  const [statusFilter, setStatusFilter] = useState('all');
  // ---- Address autocomplete (OpenStreetMap / Nominatim, no API key, KG only) ------------
  const [addrSuggestions, setAddrSuggestions] = useState([]);
  const [addrOpen, setAddrOpen] = useState(false);
  const [addrLoading, setAddrLoading] = useState(false);
  // Подсветка в списке подсказок — для стрелок и Enter, как в Яндексе.
  const [addrActive, setAddrActive] = useState(-1);
  const addrDebounce = useRef(null);
  // Запрос, который ещё летит, отменяется следующим: иначе ответ на «Аалы Токо» мог прийти
  // позже ответа на «Аалы Токомбаева 21» и затереть его.
  const addrAbort = useRef(null);

  /**
   * Границы города из поля «Город» — чтобы подсказки адреса шли только из него: «Бишкек» даёт
   * улицы Бишкека, «Ош» — Оша, «Иссык-Кульская область» — области. Ищем их у того же Nominatim
   * один раз на город и кэшируем. Не нашли (опечатка, пустое поле) — ищем по всей стране, как раньше.
   */
  const cityBoxCache = useRef(new Map());
  const cityViewbox = async (city) => {
    const name = (city || '').replace(/^\s*(г\.|город)\s*/i, '').trim();
    if (!name) return null;
    const key = name.toLowerCase();
    if (cityBoxCache.current.has(key)) return cityBoxCache.current.get(key);
    let box = null;
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=kg&accept-language=ru` +
          `&q=${encodeURIComponent(name)}`,
        { headers: { Accept: 'application/json' }, referrerPolicy: 'no-referrer' },
      );
      const [hit] = await res.json();
      // boundingbox: [юг, север, запад, восток]; viewbox ждёт запад,север,восток,юг.
      if (hit?.boundingbox?.length === 4) {
        const [south, north, west, east] = hit.boundingbox;
        box = `${west},${north},${east},${south}`;
      }
    } catch {
      /* без границ — поиск по всей стране */
    }
    cityBoxCache.current.set(key, box);
    return box;
  };

  const fetchAddrSuggestions = (q) => {
    if (addrDebounce.current) clearTimeout(addrDebounce.current);
    if (!q || q.trim().length < 3) {
      addrAbort.current?.abort();
      setAddrSuggestions([]);
      setAddrOpen(false);
      return;
    }
    addrDebounce.current = setTimeout(async () => {
      addrAbort.current?.abort();
      const controller = new AbortController();
      addrAbort.current = controller;
      try {
        setAddrLoading(true);
        const box = await cityViewbox(formData.city);
        const list = await suggestAddresses(q, box, controller.signal);
        if (controller.signal.aborted) return;
        setAddrSuggestions(list);
        setAddrActive(list.length ? 0 : -1);
        setAddrOpen(true);
      } catch (err) {
        if (err?.name !== 'AbortError') setAddrSuggestions([]);
      } finally {
        if (addrAbort.current === controller) setAddrLoading(false);
      }
    }, 250);
  };

  const pickAddress = (s) => {
    setFormData((prev) => ({ ...prev, address: s.value, city: prev.city || s.city }));
    setAddrSuggestions([]);
    setAddrOpen(false);
    setAddrActive(-1);
  };

  // Стрелки ходят по подсказкам, Enter выбирает, Esc закрывает. Enter без открытого списка
  // уходит форме как обычно — подсказкой можно и не пользоваться.
  const handleAddrKeyDown = (e) => {
    if (!addrOpen || addrSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAddrActive((i) => (i + 1) % addrSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAddrActive((i) => (i <= 0 ? addrSuggestions.length - 1 : i - 1));
    } else if (e.key === 'Enter' && addrActive >= 0) {
      e.preventDefault();
      pickAddress(addrSuggestions[addrActive]);
    } else if (e.key === 'Escape') {
      setAddrOpen(false);
    }
  };

  // Pause/resume an active offering. Persisted on the backend (POST /pause | /resume) so the
  // public site can block purchases while paused; optimistic UI with revert on failure.
  // Demo (non-API) objects toggle locally only.
  const [pausedIds, setPausedIds] = useState(() => new Set());
  const isPaused = (prop) => pausedIds.has(prop.id) || !!prop.paused;
  const handleTogglePause = async (prop) => {
    const willPause = !isPaused(prop);
    // optimistic
    setPausedIds((prev) => {
      const next = new Set(prev);
      if (willPause) next.add(prop.id); else next.delete(prop.id);
      return next;
    });

    if (prop._source === 'api') {
      try {
        if (willPause) await api.properties.pause(prop.id);
        else await api.properties.resume(prop.id);
        onAddLog(
          willPause ? 'Offering Paused' : 'Offering Resumed',
          `Продажи по объекту "${prop.name}" ${willPause ? 'приостановлены — покупка на сайте заблокирована' : 'возобновлены'}.`
        );
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        // Backend has no /pause /resume yet — keep the UI toggle (don't revert) so the admin
        // still reflects the pause; it just won't reach the public site until the backend ships it.
        onAddLog(
          willPause ? 'Offering Paused (local)' : 'Offering Resumed (local)',
          `"${prop.name}" ${willPause ? 'приостановлен' : 'возобновлён'} только в панели — на сайте пока не отразится (нужны эндпоинты /pause /resume на бэке).`,
          'WARNING'
        );
      }
      return;
    }
    onAddLog(
      willPause ? 'Offering Paused' : 'Offering Resumed',
      `Продажи по объекту "${prop.name}" ${willPause ? 'приостановлены' : 'возобновлены'} (локально).`
    );
  };

  const selectedPropImages = selectedProp ? (selectedProp.images && selectedProp.images.length > 0 ? selectedProp.images : [selectedProp.image].filter(Boolean)) : [];

  // When a property is opened, load its investor shares from the backend. On failure
  // (endpoint missing / not authed) we keep holders=null and fall back to demo data.
  useEffect(() => {
    if (!selectedProp) {
      setHolders(null);
      return;
    }
    let cancelled = false;
    setHoldersLoading(true);
    setHolders(null);
    setHoldersError('');
    api.admin
      .propertyInvestments(selectedProp.id)
      .then((list) => {
        if (cancelled) return;
        setHolders(Array.isArray(list) ? list.map((d) => mapHolderFromInvestment(d, selectedProp)) : []);
      })
      .catch((e) => {
        if (!cancelled) {
          setHolders(null);
          setHoldersError(e?.status === 401 ? 'Нужен вход (нет/просрочен токен)' : (e?.message || 'нет доступа'));
        }
      })
      .finally(() => {
        if (!cancelled) setHoldersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProp]);
  
  // Create / Edit modal state
  const [showFormModal, setShowFormModal] = useState(false);
  const [formMode, setFormMode] = useState('create'); // create, edit, addUnits, editBuilding
  // Форма про здание (регистрация или правка), а не про отдельное помещение.
  const isBuildingForm = formMode === 'create' || formMode === 'editBuilding';

  // Вкладки формы: одна длинная простыня читалась с трудом. Набор зависит от режима —
  // у помещения свои характеристики и кадастр, у здания — список помещений.
  const formTabs =
    formMode === 'edit'
      ? [
          { id: 'main', label: 'Основное' },
          { id: 'specs', label: 'Характеристики' },
          { id: 'cadastre', label: 'Кадастр и стройка' },
          { id: 'media', label: 'Фото и документы' },
          { id: 'chain', label: 'Блокчейн' },
        ]
      : formMode === 'addUnits'
        ? [{ id: 'units', label: 'Помещения' }]
        : [
            { id: 'main', label: 'Основное' },
            { id: 'units', label: 'Помещения' },
            { id: 'media', label: 'Фото и документы' },
          ];
  const [formTab, setFormTab] = useState('main');
  // Каждое открытие формы — с первой вкладки своего режима.
  useEffect(() => {
    if (showFormModal) setFormTab(formTabs[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showFormModal, formMode]);
  // Помещение, к которому при правке здания прикрепляются документы.
  const [formDocTargetId, setFormDocTargetId] = useState('');
  // Здание, в которое доводятся помещения в режиме addUnits. Держим объект целиком, а не только id:
  // mapUnitToCreateRequest берёт из него город, застройщика и год — помещение наследует их у здания.
  const [unitsTarget, setUnitsTarget] = useState(null);
  const [formData, setFormData] = useState({
    id: '',
    name: '',
    city: '',
    country: '',
    type: 'Историческая вилла',
    image: '',
    currentValuation: 2000000,
    monthlyYield: 12000,
    roi: 7.5,
    status: 'draft',
    tokenSymbol: 'ATR-',
    tokenPrice: 50,
    completionYear: 2020,
    registrationStatus: 'Pending Review',
    registrationNumber: 'CH-REG-PENDING',
    whitePaperFile: 'WhitePaper_Draft.pdf',
    appraisalValue: 2000000,
    pledgeStatus: 'Pending Appraisal',
    pledgeTrustee: 'Helvetic Trust AG',
    collateralStatus: 'Under review',
    blockchainNetwork: 'Ethereum (ERC-20/RWA)'
  });

  // Document upload
  const [docTitle, setDocTitle] = useState('');
  const [docCategory, setDocCategory] = useState('legal');
  const [docFile, setDocFile] = useState(null);
  const [docUploading, setDocUploading] = useState(false);
  const [docError, setDocError] = useState('');
  const [docSuccess, setDocSuccess] = useState(false);

  // Documents attached directly inside the create/edit form modal
  const [formDocs, setFormDocs] = useState([]);
  const [formDocTitle, setFormDocTitle] = useState('');
  const [formDocCategory, setFormDocCategory] = useState('legal');

  useEffect(() => {
    let cancelled = false;
    api.buildings
      .list()
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        setBuildings(list.map(mapBuildingFromApi));
      })
      .catch(() => {
        /* a failed fetch just falls back to the flat list of units */
      });
    return () => {
      cancelled = true;
    };
  }, [properties]);

  const formatFileSize = (bytes) => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${bytes} B`;
  };

  // Attach real files chosen from the computer
  const handleFormDocFiles = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    const customTitle = formDocTitle.trim();
    const newDocs = files.map((file, idx) => ({
      id: `doc-add-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
      // Use the typed name for the first file (if any), otherwise the real filename
      title: idx === 0 && customTitle ? customTitle : file.name,
      category: formDocCategory,
      propertyId: formData.id,
      propertyName: formData.name,
      dateStr: new Date().toISOString().split('T')[0],
      fileSize: formatFileSize(file.size),
      status: formDocCategory === 'collateral' ? 'Registered' : 'Audited',
      file, // keep the real File so it can be uploaded to the backend on create
    }));

    setFormDocs(prev => [...prev, ...newDocs]);
    setFormDocTitle('');
    e.target.value = ''; // allow re-selecting the same file
  };

  const handleRemoveFormDoc = (docId) => {
    setFormDocs(formDocs.filter(d => d.id !== docId));
  };

  const handleOpenCreate = () => {
    setFormMode('create');
    setFormData({
      id: `prop-${Date.now()}`,
      name: '',
      city: '',
      country: 'Кыргызстан', // фиксировано — поле убрано из формы
      address: '',
      developer: '',
      floors: 1,
      completionYear: 2022,
      description: '',
      // Тип объекта: жилая, коммерческая недвижимость или бизнес-центр
      type: 'Жилая недвижимость',
      // Состояние здания. '' — не указано; 'built' | 'under_construction'.
      buildStatus: '',
      constructionStage: '',
      plannedCompletionDate: '',
      plannedCompletionPrecision: 'day',
      buildingTotalAreaSqM: '',
      hasElevator: false,
      hasHeating: false,
      hasSecurity: false,
      hasParking: false,
      isFreeOfEncumbrances: null,
      encumbranceCheckedAtUtc: null,
      images: [],
      imageFiles: [], // real File objects to upload after the property is created
      image: '',
      status: 'draft',
      // Обязательно для POST /properties (property = оферта на бэке)
      tokenPrice: 50,
      totalTokens: 10000,
      currency: 'KGS',
    });
    // Здание регистрируется вместе с помещениями: одна квартира заведена сразу, остальные
    // админ добавляет кнопками ниже.
    setFormUnits([newUnit('apartment')]);
    setFormDocs([]);
    setFormDocCategory('legal');
    setFormDocTitle('');
    setSaveError('');
    setShowFormModal(true);
  };

  /**
   * «Добавить помещение» в уже существующем здании.
   *
   * Переиспользует ту же форму, что и регистрация здания, но без полей самого здания: оно уже
   * заведено, и его город/застройщик/год помещение наследует из карточки, а не из формы. Раньше
   * единственным способом добавить гараж к готовому дому было завести здание заново.
   */
  const handleOpenAddUnits = (building, e) => {
    e?.stopPropagation();
    setFormMode('addUnits');
    setUnitsTarget(building);
    // Имя здания нужно только для заголовка и логов: required-поле «Название» в этом режиме скрыто,
    // а handleSaveForm проверяет formData.name на входе.
    setFormData({ id: building.id, name: building.name, status: 'draft' });
    setFormUnits([newUnit('apartment')]);
    setFormDocs([]);
    setSaveError('');
    reportProgress('');
    setShowFormModal(true);
  };

  /**
   * «Изменить» у здания — та же форма, что и при регистрации, без помещений, фото и документов.
   * Доступно, пока все помещения в черновике или «скоро»: дальше данные здания — часть того, на
   * чём покупают. Значения, которые помещения унаследовали, бэкенд перенесёт и на них.
   */
  const handleOpenEditBuilding = (building, e) => {
    e?.stopPropagation();
    setFormMode('editBuilding');
    setFormDocTargetId(properties.find((p) => p.buildingId === building.id)?.id || '');
    setFormDocCategory('legal');
    setFormDocTitle('');
    setUnitsTarget(building);
    setFormData({
      id: building.id,
      name: building.name || '',
      description: building.description || '',
      address: building.address || '',
      city: building.city || '',
      developer: building.developer || '',
      floors: building.floors ?? '',
      completionYear: building.completionYear ?? '',
      type: building.type || 'Жилая недвижимость',
      buildStatus: building.buildStatus || '',
      constructionStage: building.constructionStage || '',
      plannedCompletionDate: building.plannedCompletionDate || '',
      plannedCompletionPrecision: building.plannedCompletionPrecision || 'day',
      buildingTotalAreaSqM: building.buildingTotalAreaSqM ?? '',
      hasElevator: building.hasElevator,
      hasHeating: building.hasHeating,
      hasSecurity: building.hasSecurity,
      hasParking: building.hasParking,
      isFreeOfEncumbrances: building.isFreeOfEncumbrances ?? null,
      encumbranceCheckedAtUtc: building.encumbranceCheckedAtUtc || null,
      status: 'draft',
    });
    setFormUnits([]);
    setFormDocs([]);
    setSaveError('');
    reportProgress('');
    setShowFormModal(true);
  };

  // Полезная площадь больше общей — домен это отклонит. Считаем здесь, чтобы сказать об этом
  // рядом с полем, а не сообщением об ошибке после отправки.
  const editUsableOverTotal =
    Number(formData.totalAreaSqM) > 0 &&
    Number(formData.usableAreaSqM) > Number(formData.totalAreaSqM);

  const handleOpenEdit = (prop, e) => {
    e.stopPropagation();
    setFormMode('edit');
    setFormData({
      ...prop,
      images: prop.images || (prop.image ? [prop.image] : []),
      // Unit fields come from the API mapper; normalise to form-friendly values.
      unitType: prop.unitType || '',
      unitNumber: prop.unitNumber || '',
      floorNumber: prop.floorNumber ?? '',
      section: prop.section || '',
      row: prop.row || '',
      spot: prop.spot || '',
      roomCount: prop.roomCount ?? '',
      totalAreaSqM: prop.totalAreaSqM ?? '',
      // Характеристики карточки: null из API -> '' для контролируемых полей.
      usableAreaSqM: prop.usableAreaSqM ?? '',
      documentedUse: prop.documentedUse || '',
      buildingClass: prop.buildingClass || '',
      wallMaterial: prop.wallMaterial || '',
      heating: prop.heating || '',
      elevator: prop.elevator || '',
      security: prop.security || '',
      parking: prop.parking || '',
      managementCompany: prop.managementCompany || '',
      // Три состояния, undefined из старой записи приводим к «не проверяли».
      isFreeOfEncumbrances:
        prop.isFreeOfEncumbrances === true || prop.isFreeOfEncumbrances === false
          ? prop.isFreeOfEncumbrances
          : null,
      encumbranceCheckedAtUtc: prop.encumbranceCheckedAtUtc || null,
      payoutFrequency: prop.payoutFrequency || '',
      locationDescription: prop.locationDescription || '',
      // Участок и кадастр: null из API -> '' для контролируемых полей.
      landAreaHectares: prop.landAreaHectares ?? '',
      landPlotCode: prop.landPlotCode || '',
      cadastralNumber: prop.cadastralNumber || '',
      constructionStage: prop.constructionStage || '',
      // <input type="date"> принимает только YYYY-MM-DD, ISO с временем он молча отвергает.
      plannedCompletionDate: (prop.plannedCompletionDate || '').slice(0, 10),
      plannedCompletionPrecision: prop.plannedCompletionPrecision || 'day',
      readinessPercent: prop.readinessPercent ?? '',
      // Условия выпуска. Минимум правим в штуках — так его и хранит бэкенд.
      totalValue: prop.totalValue ?? '',
      minPurchaseMode: 'tokens',
      rooms: (prop.rooms || []).map((r) => ({ name: r.name, areaSqM: r.areaSqM })),
    });
    setFormUnits([]);
    // Preload existing documents so the modal is the single source of truth
    setFormDocs(documents.filter(d => d.propertyId === prop.id));
    setFormDocCategory('legal');
    setFormDocTitle('');
    setShowFormModal(true);
  };

  // Announce a draft (черновик → скоро в продаже). Persists via POST /properties/{id}/announce
  // so the public site lists it under "Скоро" while true drafts stay admin-only.
  const handleAnnounceProperty = async (propId, e) => {
    e.stopPropagation();
    const matched = properties.find(p => p.id === propId);
    if (matched?._source === 'api') {
      try {
        setActionError('');
        await api.properties.announce(propId);
        onAddLog(
          'Property Announced',
          `Объект "${matched?.name}" помечен «Скоро в продаже» — появится на сайте в категории «Скоро».`
        );
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setActionError(
          `Не удалось анонсировать "${matched?.name}"${err?.status ? ` (HTTP ${err.status})` : ''}: ` +
          `${err?.message || 'нет ответа'}. ` +
          `${err?.status === 404 ? 'Эндпоинта /announce нет на бэке — публикуй сразу кнопкой «Опубликовать».' : ''}`
        );
        onAddLog(
          'Property Announce Failed',
          `Не удалось анонсировать "${matched?.name}": ${err?.message || 'нужен эндпоинт /announce на бэке'}.`,
          'ERROR'
        );
      }
      return;
    }
    setProperties(properties.map(p => (p.id === propId ? { ...p, status: 'coming_soon' } : p)));
    onAddLog('Property Announced', `Объект "${matched?.name}" помечен «Скоро в продаже» (локально).`);
  };

  // Reverse announce (скоро в продаже → черновик). Persists via POST /properties/{id}/unannounce
  // so the object is hidden from the public site again.
  const handleUnannounceProperty = async (propId, e) => {
    e.stopPropagation();
    const matched = properties.find(p => p.id === propId);
    if (matched?._source === 'api') {
      try {
        await api.properties.unannounce(propId);
        onAddLog(
          'Property Unannounced',
          `Объект "${matched?.name}" возвращён в черновики — скрыт с публичного сайта.`
        );
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setActionError(
          `Не удалось вернуть в черновик "${matched?.name}"${err?.status ? ` (HTTP ${err.status})` : ''}: ` +
          `${err?.message || 'нужен эндпоинт /unannounce на бэке'}.`
        );
        onAddLog(
          'Property Unannounce Failed',
          `Не удалось вернуть в черновик "${matched?.name}": ${err?.message || 'нужен эндпоинт /unannounce на бэке'}.`,
          'ERROR'
        );
      }
      return;
    }
    setProperties(properties.map(p => (p.id === propId ? { ...p, status: 'draft' } : p)));
    onAddLog('Property Unannounced', `Объект "${matched?.name}" возвращён в черновики (локально).`);
  };

  // Publish (черновик/скоро → открыт к покупке). Persists on the backend via
  // POST /properties/{id}/publish so the public site moves the object from "скоро"
  // to "открыт к покупке". Falls back to a local flip for demo (non-API) properties.
  /** Публикация помещения: одно действие администратора, применяется сразу. */
  const handlePublishProperty = async (propId, e) => {
    e.stopPropagation();
    const matched = properties.find(p => p.id === propId);
    if (matched?._source === 'api') {
      try {
        setActionError('');
        setActionNotice('');
        await api.properties.publish(propId);
        onAddLog(
          'Property Published',
          `Объект "${matched?.name}" опубликован — открыт к покупке на сайте.`
        );
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setActionError(
          `Не удалось опубликовать "${matched?.name}"${err?.status ? ` (HTTP ${err.status})` : ''}: ` +
          `${err?.message || 'ошибка API'}.` +
          `${err?.status === 409 ? ' Объект нельзя публиковать из текущего статуса.' : ''}`
        );
        onAddLog(
          'Property Publish Failed',
          `Не удалось опубликовать "${matched?.name}": ${err?.message || 'ошибка API'}.`,
          'ERROR'
        );
      }
      return;
    }
    setProperties(properties.map(p => (p.id === propId ? { ...p, status: 'active' } : p)));
    onAddLog('Property Published', `Объект "${matched?.name}" опубликован (локально).`);
  };

  /** Публикация здания целиком: все его помещения уходят в продажу одним действием. */
  const handlePublishBuilding = async (building, e) => {
    e.stopPropagation();
    setActionError('');
    setActionNotice('');
    try {
      const result = await api.buildings.publish(building.id);
      const published = result?.published ?? 0;
      const alreadyOpen = result?.alreadyOpen ?? 0;
      const skipped = result?.skipped ?? 0;
      onAddLog(
        'Building Published',
        `Здание "${building.name}": опубликовано помещений — ${published}.`
      );
      setActionNotice(
        `Здание «${building.name}» опубликовано: помещений открыто — ${published}` +
        `${alreadyOpen ? `, уже были открыты — ${alreadyOpen}` : ''}` +
        `${skipped ? `, пропущено (распроданы или аннулированы) — ${skipped}` : ''}.`
      );
      if (onRefreshProperties) await onRefreshProperties();
    } catch (err) {
      setActionError(
        `Не удалось опубликовать здание "${building.name}"${err?.status ? ` (HTTP ${err.status})` : ''}: ` +
        `${err?.message || 'ошибка API'}.` +
        `${err?.status === 409 ? ' В здании нет помещений для публикации.' : ''}`
      );
    }
  };

  const handleArchiveProperty = async (propId, e) => {
    e.stopPropagation();
    const matched = properties.find(p => p.id === propId);
    if (matched?._source === 'api') {
      try {
        await api.properties.complete(propId);
        onAddLog(
          'Property Completed',
          `Объект "${matched?.name}" завершён — на сайте отображается как «распродан».`
        );
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setActionError(
          `Не удалось завершить "${matched?.name}"${err?.status ? ` (HTTP ${err.status})` : ''}: ` +
          `${err?.status === 409 ? 'объект не в статусе «открыт к покупке»' : (err?.message || 'ошибка API')}.`
        );
        onAddLog(
          'Property Complete Failed',
          `Не удалось завершить "${matched?.name}": ${
            err?.status === 409 ? 'объект не в статусе «открыт к покупке»' : (err?.message || 'ошибка API')
          }.`,
          'ERROR'
        );
      }
      return;
    }
    setProperties(properties.map(p => (p.id === propId ? { ...p, status: 'archived' } : p)));
    onAddLog('Property Archived', `Объект "${matched?.name}" переведён в архив (локально).`);
  };

  // Local-only restore for demo properties. The backend "completed" state is terminal
  // (no reopen endpoint), so this is not offered for API-backed objects.
  const handleUnarchiveProperty = (propId, e) => {
    e.stopPropagation();
    const updated = properties.map(p => {
      if (p.id === propId) {
        return { ...p, status: 'active' };
      }
      return p;
    });
    setProperties(updated);

    const matched = properties.find(p => p.id === propId);
    onAddLog(
      'Property Unarchived',
      `Объект "${matched?.name}" успешно восстановлен и извлечен из архива.`
    );
  };

  // Upload newly attached photos to a property. Shared by create and edit: images are
  // compressed to WebP, and the backend's optimistic concurrency on the property row can
  // return 409 ("please retry") when adding an image, so retry a few times with backoff.
  // `meta` — { kind, caption } for every file of this batch (see imageMeta).
  const uploadImages = async (ownerId, files, uploader = api.properties.uploadImage, meta = {}) => {
    for (const file of files || []) {
      const compressed = await compressImage(file); // → WebP, light compression
      const isWebp = compressed?.type === 'image/webp';
      const base = (file.name || 'photo').replace(/\.[^.]+$/, '');
      const name = base + (isWebp ? '.webp' : '');
      for (let attempt = 0; ; attempt++) {
        try {
          await uploader(ownerId, compressed, name, meta);
          break;
        } catch (err) {
          if (err?.status === 409 && attempt < 3) {
            await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    }
  };

  /**
   * Заводит помещения в здании `buildingId`: property со своим выпуском, затем его фото и документы.
   *
   * Общая для регистрации нового здания и для добавления помещений в уже существующее — оба режима
   * делают ровно одно и то же, отличаясь только тем, откуда взялся buildingId.
   *
   * Возвращает id созданных помещений и список файлов, которые не долетели. Неудавшийся документ
   * НЕ откатывает помещение: оно уже создано на сервере, и притвориться, что его нет, нельзя —
   * поэтому про такие файлы честно сообщаем, чтобы админ доложил их руками.
   */
  const createUnitsAsync = async (units, buildingLike, buildingId, status) => {
    const createdUnitIds = [];
    const failedUnitDocs = [];

    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      const label = `${UNIT_TYPE_LABELS[unit.unitType] || 'Помещение'}${unit.unitNumber ? ` №${unit.unitNumber}` : ''}`;
      reportProgress(`Создаём помещение ${i + 1} из ${units.length}: ${label}…`);

      const unitId = await api.properties.create(
        mapUnitToCreateRequest(unit, buildingLike, buildingId));
      createdUnitIds.push(unitId);

      const unitFiles = (unit.imageFiles || []).slice(0, MAX_IMAGES);
      if (unitFiles.length) {
        reportProgress(`Фото помещения ${i + 1} (${unitFiles.length})…`);
        await uploadImages(unitId, unitFiles);
      }

      // Документы этого помещения — техпаспорт гаража, выписка на квартиру. Уходят на его
      // собственный выпуск, а не в общий пакет здания: у каждого помещения он свой.
      const unitDocs = unit.docFiles || [];
      if (unitDocs.length) {
        reportProgress(`Документы помещения ${i + 1} (${unitDocs.length})…`);
        for (const file of unitDocs) {
          try {
            await api.properties.uploadDocument(unitId, file, file.name);
          } catch {
            /* один неудавшийся файл не отменяет уже созданное помещение */
            failedUnitDocs.push(`${label}: ${file.name}`);
          }
        }
      }

      // POST /properties всегда создаёт черновик. Выбранный статус «скоро в продаже» проставляем
      // отдельным вызовом — на каждое помещение, статус живёт на выпуске.
      if (status === 'coming_soon') {
        await api.properties.announce(unitId);
      }
    }

    return { createdUnitIds, failedUnitDocs };
  };

  const handleSaveForm = async (e) => {
    e.preventDefault();
    saveStepRef.current = '';
    if (!formData.name) return;

    // Доведение помещений в уже существующее здание: самого здания не касаемся вовсе.
    if (formMode === 'addUnits') {
      if (formUnits.length === 0) {
        setSaveError('Добавьте хотя бы одно помещение.');
        return;
      }

      setSaving(true);
      setSaveError('');
      reportProgress('');
      try {
        const { createdUnitIds, failedUnitDocs } = await createUnitsAsync(
          formUnits, unitsTarget, unitsTarget.id, formData.status);

        const docCount = formUnits.reduce((acc, u) => acc + (u.docFiles || []).length, 0);
        onAddLog(
          'Property Asset Created',
          `В здание "${unitsTarget.name}" добавлено помещений: ${createdUnitIds.length}` +
            `${formData.status === 'coming_soon' ? ' («Скоро в продаже»)' : ''}` +
            `${docCount ? `, документов: ${docCount - failedUnitDocs.length} из ${docCount}` : ''}.` +
            `${failedUnitDocs.length ? ` Не загрузились: ${failedUnitDocs.join(', ')}.` : ''}`
        );

        setShowFormModal(false);
        setUnitsTarget(null);
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setSaveError(describeSaveError(err, saveStepRef.current, 'Не удалось добавить помещения на сервере'));
      } finally {
        setSaving(false);
        reportProgress('');
      }
      return;
    }

    if (formMode === 'editBuilding') {
      // Проверяем ДО сохранения: иначе здание сохранится, а документы молча останутся без места.
      if (formDocs.some((d) => d.file) && !formDocTargetId && formUnits.length === 0) {
        setSaveError('Документы некуда прикрепить: в здании нет помещений. Добавьте помещение ниже.');
        return;
      }
      setSaving(true);
      setSaveError('');
      reportProgress('Сохраняем здание…');
      try {
        await api.buildings.update(formData.id, mapBuildingToUpdateRequest(formData));
        // Новые помещения — тем же путём, что при регистрации здания; наследуют уже
        // сохранённые данные здания из формы.
        const { createdUnitIds, failedUnitDocs } = formUnits.length
          ? await createUnitsAsync(formUnits, formData, formData.id, formData.status)
          : { createdUnitIds: [], failedUnitDocs: [] };

        // Документы — к выбранному помещению, а если в здании помещений не было, к первому новому.
        const docTarget = formDocTargetId || createdUnitIds[0];
        const docsWithFiles = formDocs.filter((d) => d.file);
        for (const d of docsWithFiles) {
          reportProgress(`Загружаем документ «${d.title || d.file.name}»…`);
          try {
            await api.properties.uploadDocument(
              docTarget, d.file, d.file.name || d.title, { category: d.category, title: d.title });
          } catch {
            failedUnitDocs.push(d.title || d.file.name);
          }
        }
        onAddLog(
          'Property Asset Updated',
          `Изменено здание "${formData.name}"` +
            (createdUnitIds.length ? `, добавлено помещений: ${createdUnitIds.length}` : '') +
            (docsWithFiles.length ? `, документов: ${docsWithFiles.length}` : '') +
            (failedUnitDocs.length ? `. Не загрузились: ${failedUnitDocs.join(', ')}` : '') + '.'
        );
        setShowFormModal(false);
        setUnitsTarget(null);
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setSaveError(describeSaveError(err, saveStepRef.current, 'Не удалось сохранить здание'));
      } finally {
        setSaving(false);
        reportProgress('');
      }
      return;
    }

    if (formMode === 'create') {
      // Объект = здание. Оно само токенов не выпускает: выпуск идёт на каждое помещение внутри.
      // Порядок: 1) создать здание, 2) фото здания, 3) на каждое помещение — property со своим
      // выпуском + его фото.
      if (formUnits.length === 0) {
        setSaveError('Добавьте хотя бы одно помещение — выпуск токенов идёт на квартиру/гараж, а не на здание.');
        return;
      }

      setSaving(true);
      setSaveError('');
      reportProgress('Создаём здание…');
      try {
        const buildingId = await api.buildings.create(mapBuildingToCreateRequest(formData));

        const files = (formData.imageFiles || []).slice(0, MAX_IMAGES);
        if (files.length) {
          reportProgress(`Загружаем фото здания (${files.length})…`);
          await uploadImages(buildingId, files, api.buildings.uploadImage, imageMeta(formData));
        }

        const { createdUnitIds, failedUnitDocs } = await createUnitsAsync(
          formUnits, formData, buildingId, formData.status);

        // Документы бэкенд хранит только на выпуске (POST /properties/{id}/documents), не на
        // здании, поэтому общий пакет правоустанавливающих файлов уходит к первому помещению.
        const firstUnitId = createdUnitIds[0];
        const docsWithFiles = formDocs.filter((d) => d.file);
        if (docsWithFiles.length) reportProgress(`Загружаем документы (${docsWithFiles.length})…`);
        for (const d of docsWithFiles) {
          try {
            await api.properties.uploadDocument(
              firstUnitId, d.file, d.file.name || d.title,
              { category: d.category, title: d.title });
          } catch {
            /* skip a failed document upload but keep creating the object */
          }
        }
        const localOnlyDocs = formDocs.filter((d) => !d.file);
        if (localOnlyDocs.length) {
          const synced = localOnlyDocs.map(d => ({ ...d, propertyId: firstUnitId, propertyName: formData.name }));
          setDocuments([...synced, ...documents.filter(d => d.propertyId !== formData.id)]);
        }

        const unitDocCount = formUnits.reduce((acc, u) => acc + (u.docFiles || []).length, 0);
        onAddLog(
          'Property Asset Created',
          `Создано здание "${formData.name}" на сервере, помещений с выпуском: ${createdUnitIds.length}` +
            `${formData.status === 'coming_soon' ? ' («Скоро в продаже»)' : ''}` +
            `${files.length ? `, фото здания: ${files.length}` : ''}` +
            `${unitDocCount ? `, документов помещений: ${unitDocCount - failedUnitDocs.length} из ${unitDocCount}` : ''}.` +
            `${failedUnitDocs.length ? ` Не загрузились: ${failedUnitDocs.join(', ')}.` : ''}`
        );
        setShowFormModal(false);
        // Refresh from the backend so the new units (with photos) appear.
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setSaveError(describeSaveError(err, saveStepRef.current, 'Не удалось создать объект'));
      } finally {
        setSaving(false);
        reportProgress('');
      }
      return;
    }

    // EDIT.
    const original = properties.find(p => p.id === formData.id);
    const isApi = original?._source === 'api';
    // Newly attached photos (File objects from the picker) — existing ones are plain URLs.
    const newImageFiles = (formData.imageFiles || []).slice(0, MAX_IMAGES);
    // Newly attached document files (have a real File); preloaded docs don't and stay local.
    const newDocFiles = formDocs.filter(d => d.file);
    const localDocs = formDocs
      .filter(d => !d.file)
      .map(d => ({ ...d, propertyId: formData.id, propertyName: formData.name }));
    setDocuments([...localDocs, ...documents.filter(d => d.propertyId !== formData.id)]);

    const statusChanged = original && formData.status !== original.status;

    if (isApi) {
      const from = original.status;
      const to = formData.status;
      setSaving(true);
      setSaveError('');
      try {
        // 1) Persist the descriptive + unit fields (type, number, floor, area, room breakdown).
        //    PATCH sends `rooms` in full: the admin edits that table as a whole, so an emptied
        //    table has to clear the breakdown rather than silently keep the old rows.
        await api.properties.update(formData.id, mapUnitToUpdateRequest(formData));
        // 2) Upload newly attached photos to the backend.
        await uploadImages(formData.id, newImageFiles, api.properties.uploadImage, imageMeta(formData));
        // 3) Upload newly attached documents to the backend.
        for (const d of newDocFiles) {
          await api.properties.uploadDocument(
            formData.id, d.file, d.file.name || d.title,
            { category: d.category, title: d.title });
        }
        // 4) Persist a status change via the lifecycle endpoints (forward-only, draft⇄coming_soon).
        if (statusChanged) {
          if (to === 'coming_soon' && from === 'draft') {
            await api.properties.announce(formData.id);
          } else if (to === 'draft' && from === 'coming_soon') {
            await api.properties.unannounce(formData.id);
          } else if (to === 'active' && (from === 'draft' || from === 'coming_soon')) {
            await api.properties.publish(formData.id);
          } else if (to === 'archived' && from === 'active') {
            await api.properties.complete(formData.id);
          } else {
            setSaveError(
              `Переход «${STATUS_LABELS[from] || from}» → «${STATUS_LABELS[to] || to}» не поддерживается. ` +
              `Доступно: черновик ⇄ скоро в продаже, далее только вперёд (→ открыт к покупке → распродан).`
            );
            setSaving(false);
            return;
          }
        }
        onAddLog(
          'Property Asset Updated',
          `Помещение "${formData.name}" сохранено на сервере` +
            (newImageFiles.length ? `, фото загружено: ${newImageFiles.length}` : '') +
            (newDocFiles.length ? `, документов загружено: ${newDocFiles.length}` : '') +
            (statusChanged ? `, статус: «${STATUS_LABELS[to] || to}»` : '') + '.'
        );
        setShowFormModal(false);
        if (onRefreshProperties) await onRefreshProperties();
      } catch (err) {
        setSaveError(describeSaveError(err, saveStepRef.current, 'Не удалось сохранить изменения на сервере'));
      } finally {
        setSaving(false);
      }
      return;
    }

    // Local update (demo properties, or API property with no status change — other fields
    // aren't persistable without a backend update endpoint).
    const updated = properties.map(p => p.id === formData.id ? formData : p);
    setProperties(updated);
    onAddLog('Property Asset Updated', `Обновлены параметры актива "${formData.name}" (локально).`);
    if (selectedProp && selectedProp.id === formData.id) {
      setSelectedProp(formData);
      setActiveImgIndex(0);
    }
    setShowFormModal(false);
  };

  // Add Document simulation
  const handleAddDocument = async (e) => {
    e.preventDefault();
    if (!docFile || docUploading) return;

    // Backend object → actually upload the file (POST /properties/{id}/documents).
    if (selectedProp._source === 'api') {
      setDocUploading(true);
      setDocError('');
      try {
        const saved = await api.properties.uploadDocument(
          selectedProp.id, docFile, docFile.name,
          { category: docCategory, title: docTitle });
        // Show it immediately (backend returns id/url/fileName) and keep the list persistent.
        setSelectedProp((prev) => ({
          ...prev,
          documents: [
            {
              id: saved?.id,
              fileName: saved?.fileName || docFile.name,
              url: saved?.url,
              contentType: saved?.contentType,
              // Категорию и название возвращает бэкенд — берём их, а не то, что было в форме:
              // нераспознанную категорию он кладёт как «не указано», и список должен показать
              // то, что реально сохранено.
              category: saved?.category || 'unspecified',
              title: saved?.title || null,
              displayName: saved?.displayName || saved?.fileName || docFile.name,
            },
            ...(prev.documents || []),
          ],
        }));
        onAddLog('Document Uploaded', `Документ "${docFile.name}" загружен на сервер для "${selectedProp.name}".`);
        setDocSuccess(true);
        setDocTitle('');
        setDocFile(null);
        setTimeout(() => setDocSuccess(false), 2000);
        if (onRefreshProperties) onRefreshProperties();
      } catch (err) {
        setDocError(
          err?.status === 401 ? 'Нужен вход администратора (нет/просрочен токен)'
          : err?.status === 403 ? 'Недостаточно прав (нужна роль Admin)'
          : err?.status === 413 ? 'Файл слишком большой для сервера'
          : (err?.problem?.detail || err?.message || 'Не удалось загрузить документ на сервер')
        );
      } finally {
        setDocUploading(false);
      }
      return;
    }

    // Demo (non-API) object → local record only.
    const newDoc = {
      id: `doc-add-${Date.now()}`,
      title: docTitle || docFile.name,
      category: docCategory,
      propertyName: selectedProp.name,
      propertyId: selectedProp.id,
      dateStr: new Date().toISOString().split('T')[0],
      fileSize: `${(docFile.size / (1024 * 1024)).toFixed(1)} MB`,
      status: docCategory === 'collateral' ? 'Registered' : 'Audited'
    };
    setDocuments([newDoc, ...documents]);
    onAddLog('Document Uploaded', `Загружен документ "${newDoc.title}" для объекта "${selectedProp.name}" (локально).`);
    setDocSuccess(true);
    setDocTitle('');
    setDocFile(null);
    setTimeout(() => setDocSuccess(false), 2000);
  };

  const handleDeleteDocument = async (doc) => {
    // Backend document → delete on the server; else just drop the local demo record.
    if (doc._api && selectedProp?._source === 'api') {
      try {
        await api.properties.deleteDocument(selectedProp.id, doc.id);
        setSelectedProp((prev) => ({
          ...prev,
          documents: (prev.documents || []).filter((d) => d.id !== doc.id),
        }));
        onAddLog('Document Removed', `Документ "${doc.title}" удалён с сервера.`);
        if (onRefreshProperties) onRefreshProperties();
      } catch (err) {
        setDocError(err?.message || 'Не удалось удалить документ на сервере');
      }
      return;
    }
    setDocuments(documents.filter(d => d.id !== doc.id));
    onAddLog('Document Removed', 'Администратор удалил файл из реестра объекта (локально).');
  };

  const getFilteredProperties = () => {
    if (statusFilter === 'all') return properties;
    return properties.filter(p => p.status === statusFilter);
  };

  const buildingNames = useMemo(
    () => Object.fromEntries(buildings.map((b) => [b.id, b.name])),
    [buildings],
  );

  // The registry is a list of BUILDINGS holding their units, not a flat wall of apartments. A unit
  // whose building is missing from GET /buildings (or a standalone issue) still shows on its own,
  // so nothing can silently disappear from the registry.
  const groupedView = useMemo(() => {
    const filtered = getFilteredProperties();
    const unitsByBuilding = new Map();
    const standalone = [];
    filtered.forEach((p) => {
      if (p.buildingId && buildingNames[p.buildingId]) {
        if (!unitsByBuilding.has(p.buildingId)) unitsByBuilding.set(p.buildingId, []);
        unitsByBuilding.get(p.buildingId).push(p);
      } else {
        standalone.push(p);
      }
    });
    // A building with no unit in the current filter is still listed (empty), so a freshly created
    // object never looks lost — except while a status filter is on, where it would be noise.
    const groups = buildings
      .map((b) => ({ building: b, units: unitsByBuilding.get(b.id) || [] }))
      .filter((g) => g.units.length > 0 || statusFilter === 'all');
    return { groups, standalone };
  }, [properties, buildings, buildingNames, statusFilter]);

  // Помещения здания, открытого на правку, — все, без фильтра по статусу. Без useMemo: фильтр
  // дешёвый, а ручная мемоизация по formData.id ломала оптимизацию React Compiler (ошибка линта).
  const editBuildingUnits =
    formMode === 'editBuilding' ? properties.filter((p) => p.buildingId === formData.id) : [];

  // Everything registered inside the open building — deliberately ignoring the status filter, so the
  // building card is the full passport of the object (that is what a brochure is generated from).
  const selectedBuildingUnits = useMemo(
    () => (selectedBuilding ? properties.filter((p) => p.buildingId === selectedBuilding.id) : []),
    [selectedBuilding, properties],
  );

  const buildingTotals = useMemo(() => {
    const acc = { area: 0, tokens: 0, sold: 0, value: 0 };
    selectedBuildingUnits.forEach((u) => {
      acc.area += Number(u.totalAreaSqM) || 0;
      const total = Number(u.totalTokens) || 0;
      acc.tokens += total;
      acc.sold += total - (Number(u.availableTokens ?? total) || 0);
      acc.value += Number(u.totalValue ?? (Number(u.tokenPrice) || 0) * total) || 0;
    });
    return acc;
  }, [selectedBuildingUnits]);

  // One registry card. Used both inside a building group and for standalone issues, so a unit
  // looks the same wherever it is listed.
  const renderPropertyCard = (prop) => {
  const propDocsCount =
    (Array.isArray(prop.documents) ? prop.documents.length : 0) +
    documents.filter(d => d.propertyId === prop.id).length;

  return (
    <div
      key={prop.id}
      onClick={() => { setSelectedProp(prop); setActiveSubTab('info'); setActiveImgIndex(0); }}
      className="bg-white border border-gray-100 hover:border-[#A38D6D] rounded-sm overflow-hidden shadow-xs hover:shadow-md transition-all cursor-pointer flex flex-col justify-between group"
    >
      {/* Image & Header */}
      <div className="relative h-44 w-full bg-gray-100 overflow-hidden">
        <img 
          src={(prop.images && prop.images.length > 0) ? prop.images[0] : prop.image} 
          alt={prop.name}
          className="w-full h-full object-cover group-hover:scale-102 transition-transform duration-500"
          referrerPolicy="no-referrer"
        />
        
        {/* Visual state badge */}
        <span className={`absolute top-3 left-3 text-[8px] font-mono font-bold uppercase tracking-wider px-2 py-1 rounded shadow-xs ${
          prop.status === 'active' ? 'bg-emerald-600 text-white' :
          prop.status === 'coming_soon' ? 'bg-sky-600 text-white' :
          prop.status === 'draft' ? 'bg-amber-500 text-white' :
          'bg-gray-500 text-white'
        }`}>
          {prop.status === 'active' ? 'В портфеле' :
           prop.status === 'coming_soon' ? 'Скоро в продаже' :
           prop.status === 'draft' ? 'Черновик' : 'Распродан'}
        </span>

        {/* Paused badge — sales temporarily halted */}
        {isPaused(prop) && (
          <span className="absolute top-3 right-3 flex items-center gap-1 bg-amber-500 text-white text-[8px] font-mono font-bold uppercase tracking-wider px-2 py-1 rounded shadow-xs">
            <Pause size={9} />
            Приостановлен
          </span>
        )}

        {prop.type && (
          <span className="absolute bottom-3 right-3 bg-[#111111]/80 backdrop-blur-xs text-white text-[8px] font-mono tracking-widest px-2.5 py-1 uppercase rounded">
            {prop.type}
          </span>
        )}
      </div>

      {/* Body Details */}
      <div className="p-5 flex-1 flex flex-col justify-between">
        <div>
          {(prop.city || prop.country) && (
            <div className="flex items-center gap-1 text-[10px] text-[#A38D6D] font-bold font-mono uppercase tracking-wider">
              <MapPin size={10} />
              <span>{[prop.city, prop.country].filter(Boolean).join(', ')}</span>
            </div>
          )}

          <h3 className="text-sm font-serif font-bold text-gray-900 mt-1 leading-tight group-hover:text-[#A38D6D] transition-colors">
            {prop.name}
          </h3>

          {(prop.type || prop.completionYear) && (
            <p className="text-[11px] text-gray-400 mt-1">
              {[prop.type, prop.completionYear ? `Год: ${prop.completionYear}` : null].filter(Boolean).join(' • ')}
            </p>
          )}

          {prop.buildingId && buildingNames[prop.buildingId] && (
            <p className="text-[10px] text-gray-500 mt-1 flex items-center gap-1">
              <Building size={10} className="text-gray-400" />
              {buildingNames[prop.buildingId]}
            </p>
          )}

          {/* Что это за помещение внутри здания (у самостоятельных выпусков полей нет). */}
          {prop.unitType && (
            <p className="text-[10px] font-mono text-[#A38D6D] mt-1.5">
              {[
                UNIT_TYPE_LABELS[prop.unitType] || 'Помещение',
                prop.unitNumber ? `№${prop.unitNumber}` : null,
                prop.roomCount ? `${prop.roomCount}-комн.` : null,
                isParkingUnitType(prop.unitType) && formatParkingSpot(prop) !== '—'
                  ? formatParkingSpot(prop)
                  : null,
                prop.totalAreaSqM ? `${Number(prop.totalAreaSqM).toFixed(2)} м²` : null,
                prop.floorNumber != null ? `${prop.floorNumber} эт.` : null,
              ].filter(Boolean).join(' • ')}
            </p>
          )}
        </div>

        {/* Readouts: token economics for API/tokenized objects, else object info */}
        <div className="grid grid-cols-2 gap-4 border-t border-gray-50 pt-4 mt-4 text-[11px]">
          {prop.tokenPrice != null ? (
            <>
              <div>
                <span className="text-[9px] uppercase tracking-wider text-gray-400 font-semibold block">Цена токена</span>
                <span className="font-bold font-mono text-gray-800">{formatMoney(prop.tokenPrice, prop.currency)}</span>
              </div>
              <div>
                <span className="text-[9px] uppercase tracking-wider text-gray-400 font-semibold block">Доступно / Всего</span>
                <span className="font-bold font-mono text-gray-800">
                  {formatTokens(prop.availableTokens)} / {formatTokens(prop.totalTokens)}
                </span>
              </div>
            </>
          ) : (
            <>
              <div>
                <span className="text-[9px] uppercase tracking-wider text-gray-400 font-semibold block">Застройщик</span>
                <span className="font-bold text-gray-800 truncate block">{prop.developer || '—'}</span>
              </div>
              <div>
                <span className="text-[9px] uppercase tracking-wider text-gray-400 font-semibold block">Этажность</span>
                <span className="font-bold font-mono text-gray-800">{prop.floors ? `${prop.floors} эт.` : '—'}</span>
              </div>
            </>
          )}
        </div>

        {/* Sold progress: how much of the total token supply is already bought */}
        {prop.totalTokens != null && prop.totalTokens > 0 && (() => {
          const sold = Math.max(0, Math.min(100,
            ((prop.totalTokens - (prop.availableTokens ?? prop.totalTokens)) / prop.totalTokens) * 100));
          return (
            <div className="mt-4">
              <div className="flex justify-between items-center text-[9px] font-mono mb-1">
                <span className="uppercase tracking-wider text-gray-400 font-semibold">Продано долей</span>
                <span className="font-bold text-gray-700">{sold.toFixed(2)}%</span>
              </div>
              <div className="w-full bg-gray-100 h-1.5 rounded overflow-hidden">
                <div className="h-full bg-[#A38D6D] transition-all duration-500" style={{ width: `${sold}%` }} />
              </div>
            </div>
          );
        })()}

        {/* Admin metadata */}
        <div className="mt-4 pt-3 border-t border-dashed border-gray-100 flex items-center justify-between text-[10px] text-gray-500 font-mono">
          <span className="flex items-center gap-1">
            <FileText size={12} className="text-[#A38D6D]" />
            {propDocsCount} док.
          </span>
          
          <div className="flex gap-2">
            <button
              onClick={(e) => handleOpenEdit(prop, e)}
              className="flex items-center gap-1 px-2 py-1 text-gray-600 hover:text-white hover:bg-[#A38D6D] border border-gray-200 hover:border-[#A38D6D] rounded transition-colors text-[10px] font-mono font-bold uppercase tracking-wider"
              title="Редактировать параметры"
            >
              <Edit3 size={11} />
              <span>Изменить</span>
            </button>
            {/* "Скоро" is an optional stop on the way to sale — a draft can also go straight to
                open, which is what the backend's own draft -> open transition does. */}
            {prop.status === 'draft' && (
              <>
                <button
                  onClick={(e) => handleAnnounceProperty(prop.id, e)}
                  className="flex items-center gap-1 px-2 py-1 text-sky-700 hover:text-white hover:bg-sky-600 border border-sky-200 hover:border-sky-600 rounded transition-colors text-[10px] font-mono font-bold uppercase tracking-wider"
                  title="Пометить «Скоро в продаже» — покажется на сайте в категории «Скоро»"
                >
                  <Megaphone size={11} />
                  <span>Скоро</span>
                </button>
                <button
                  onClick={(e) => handlePublishProperty(prop.id, e)}
                  className="flex items-center gap-1 px-2 py-1 text-emerald-700 hover:text-white hover:bg-emerald-600 border border-emerald-200 hover:border-emerald-600 rounded transition-colors text-[10px] font-mono font-bold uppercase tracking-wider"
                  title="Опубликовать сразу — открыть к покупке на сайте, минуя «Скоро»"
                >
                  <Rocket size={11} />
                  <span>Опубликовать</span>
                </button>
              </>
            )}
            {prop.status === 'coming_soon' && (
              <>
                <button
                  onClick={(e) => handlePublishProperty(prop.id, e)}
                  className="flex items-center gap-1 px-2 py-1 text-emerald-700 hover:text-white hover:bg-emerald-600 border border-emerald-200 hover:border-emerald-600 rounded transition-colors text-[10px] font-mono font-bold uppercase tracking-wider"
                  title="Опубликовать — открыть к покупке на сайте"
                >
                  <Rocket size={11} />
                  <span>Опубликовать</span>
                </button>
                <button
                  onClick={(e) => handleUnannounceProperty(prop.id, e)}
                  className="p-1 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded transition-colors"
                  title="Вернуть в черновик — скрыть с сайта"
                >
                  <Undo2 size={13} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
  };

  return (
    <div className="space-y-8 font-sans text-left">
      
      {/* Header Panel */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-gray-150">
        <div>
          <span className="text-[9px] uppercase tracking-widest text-[#A38D6D] font-bold block mb-1">
            Государственный кадастровый реестр
          </span>
          <h2 className="text-xl font-serif font-bold text-gray-900">
            Управление Органами & Активами RWA
          </h2>
        </div>
        <button
          onClick={handleOpenCreate}
          className="flex items-center gap-1.5 bg-[#A38D6D] hover:bg-[#8e7b5e] text-white px-4 py-2.5 rounded text-[10px] uppercase font-bold tracking-widest transition-all cursor-pointer"
        >
          <Plus size={12} />
          <span>Создать объект</span>
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2 pb-1 border-b border-gray-100">
        {[
          { id: 'all', label: 'Все объекты' },
          { id: 'coming_soon', label: 'Скоро в продаже' },
          { id: 'active', label: 'В портфеле (Активные)' },
          { id: 'draft', label: 'Черновики' },
          { id: 'archived', label: 'Распроданные' }
        ].map((tab) => {
          const count = tab.id === 'all' 
            ? properties.length 
            : properties.filter(p => p.status === tab.id).length;
          return (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-[10px] font-mono uppercase tracking-wider rounded-sm transition-all cursor-pointer flex items-center gap-1.5 border ${
                statusFilter === tab.id 
                  ? 'bg-[#A38D6D] border-[#A38D6D] text-white font-bold' 
                  : 'bg-white border-gray-200 text-gray-600 hover:border-gray-400'
              }`}
            >
              <span>{tab.label}</span>
              <span className={`px-1.5 py-0.2 text-[8px] rounded-full font-bold ${
                statusFilter === tab.id ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-500'
              }`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {actionNotice && (
        <div className="flex items-start gap-2 border border-sky-200 bg-sky-50 text-sky-800 rounded-sm px-4 py-3">
          <ShieldAlert size={14} className="mt-0.5 shrink-0" />
          <p className="flex-1 text-[11px] leading-relaxed">{actionNotice}</p>
          <button
            type="button"
            onClick={() => setActionNotice('')}
            className="text-[11px] font-mono text-sky-400 hover:text-sky-800 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {actionError && (
        <div className="flex items-start gap-2 border border-red-200 bg-red-50 text-red-700 rounded-sm px-4 py-3">
          <ShieldAlert size={14} className="mt-0.5 shrink-0" />
          <p className="flex-1 text-[11px] leading-relaxed">{actionError}</p>
          <button
            type="button"
            onClick={() => setActionError('')}
            className="text-[11px] font-mono text-red-400 hover:text-red-700 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Registry: every building with the units registered inside it. */}
      <div className="space-y-8">
        {groupedView.groups.map(({ building, units }) => {
          const collapsed = collapsedBuildings.has(building.id);
          return (
            <div key={building.id} className="border border-gray-200 rounded-sm bg-gray-50/40 overflow-hidden">
              {/* Building header — the physical object; it issues no tokens of its own. */}
              <div
                onClick={() => { setSelectedBuilding(building); setBuildingImgIndex(0); }}
                className="flex items-start gap-4 p-4 bg-white border-b border-gray-150 cursor-pointer hover:bg-[#FAF8F3]/60 transition-colors group/bld"
              >
                <img
                  src={building.image}
                  alt={building.name}
                  className="w-24 h-20 object-cover rounded-sm bg-gray-100 shrink-0"
                  referrerPolicy="no-referrer"
                />
                <div className="flex-1 min-w-0">
                  <span className="text-[9px] uppercase font-bold tracking-widest text-[#A38D6D] flex items-center gap-1">
                    <Building size={10} />
                    Здание
                  </span>
                  <h3 className="text-base font-serif font-bold text-gray-900 leading-tight mt-0.5 truncate">
                    {building.name}
                  </h3>
                  <p className="text-[10px] text-gray-500 font-mono mt-1 truncate">
                    {[building.city, building.address, building.developer,
                      building.floors ? `${building.floors} эт.` : null,
                      building.completionYear ? `Год: ${building.completionYear}` : null,
                    ].filter(Boolean).join(' • ') || '—'}
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[10px] font-mono text-gray-500">
                    {units.length} из {building.unitCount || units.length} помещ.
                  </span>
                  <span className="hidden sm:inline text-[9px] uppercase font-bold tracking-wider text-[#A38D6D] opacity-0 group-hover/bld:opacity-100 transition-opacity">
                    Карточка здания
                  </span>
                  {/* Правка здания — пока все его помещения в черновике или «скоро». */}
                  {building.isEditable && (
                    <button
                      type="button"
                      onClick={(e) => handleOpenEditBuilding(building, e)}
                      className="flex items-center gap-1.5 border border-gray-200 text-gray-600 hover:text-[#A38D6D] hover:border-[#A38D6D] px-3 py-1.5 rounded text-[9px] uppercase font-bold tracking-wider cursor-pointer"
                      title="Изменить данные здания. Доступно, пока помещения не открыты к продаже"
                    >
                      <Edit3 size={11} />
                      <span>Изменить здание</span>
                    </button>
                  )}
                  {/* Довести помещение в уже готовое здание — гараж, ещё одну квартиру. */}
                  <button
                    type="button"
                    onClick={(e) => handleOpenAddUnits(building, e)}
                    className="flex items-center gap-1.5 border border-gray-200 text-gray-600 hover:text-[#A38D6D] hover:border-[#A38D6D] px-3 py-1.5 rounded text-[9px] uppercase font-bold tracking-wider cursor-pointer"
                    title="Добавить в это здание новое помещение — квартиру, гараж, паркинг"
                  >
                    <Plus size={11} />
                    <span>Помещение</span>
                  </button>

                  {/* Публикация здания разом: все его квартиры и гаражи уходят в продажу. */}
                  {units.some((u) => u.status === 'draft' || u.status === 'coming_soon') && (
                    <button
                      type="button"
                      onClick={(e) => handlePublishBuilding(building, e)}
                      className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded text-[9px] uppercase font-bold tracking-wider cursor-pointer"
                      title="Опубликовать здание целиком — открыть к покупке все его помещения"
                    >
                      <Rocket size={11} />
                      <span>Опубликовать здание</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setCollapsedBuildings((prev) => {
                      const next = new Set(prev);
                      if (next.has(building.id)) next.delete(building.id); else next.add(building.id);
                      return next;
                    }); }}
                    className="p-1.5 text-gray-400 hover:text-[#A38D6D] border border-gray-200 rounded cursor-pointer"
                    title={collapsed ? 'Показать помещения' : 'Свернуть'}
                  >
                    <ChevronDown size={14} className={collapsed ? "-rotate-90 transition-transform" : "transition-transform"} />
                  </button>
                </div>
              </div>

              {!collapsed && (
                <div className="p-4">
                  {units.length === 0 ? (
                    <p className="text-[11px] text-gray-400 font-mono py-4 text-center">
                      В этом здании ещё нет помещений.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                      {units.map(renderPropertyCard)}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Standalone issues: not attached to any building. */}
        {groupedView.standalone.length > 0 && (
          <div>
            {groupedView.groups.length > 0 && (
              <span className="block text-[9px] uppercase font-bold tracking-widest text-gray-400 mb-3">
                Отдельные выпуски (вне здания)
              </span>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {groupedView.standalone.map(renderPropertyCard)}
            </div>
          </div>
        )}
      </div>

      {/* Selected Property Detail Bottom/Side Modal Panel */}
      <AnimatePresence>
        {selectedProp && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-end z-50 p-0 sm:p-4">
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 220 }}
              className="bg-white h-full sm:h-full sm:max-h-[96vh] w-full max-w-2xl sm:rounded-sm shadow-2xl flex flex-col justify-between overflow-hidden text-left border-l border-gray-200"
            >
              {/* Modal Header */}
              <div className="relative h-48 bg-gray-100 shrink-0">
                <img 
                  src={selectedPropImages[activeImgIndex] || 'https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&q=80&w=800'} 
                  alt={selectedProp.name}
                  className="w-full h-full object-cover transition-all duration-300"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent pointer-events-none" />
                
                {selectedPropImages.length > 1 && (
                  <div className="absolute bottom-4 right-6 flex gap-1.5 z-10 bg-black/40 backdrop-blur-xs p-1.5 rounded-full">
                    {selectedPropImages.map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setActiveImgIndex(idx)}
                        className={`w-2 h-2 rounded-full transition-all cursor-pointer ${
                          activeImgIndex === idx ? 'bg-[#A38D6D] scale-125' : 'bg-white/60 hover:bg-white'
                        }`}
                        title={`Слайд ${idx + 1}`}
                      />
                    ))}
                  </div>
                )}

                <button
                  onClick={() => setSelectedProp(null)}
                  className="absolute top-4 right-4 cursor-pointer bg-black/50 text-white hover:bg-black/80 w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold font-mono transition-colors"
                >
                  ✕
                </button>

                <div className="absolute bottom-4 left-6 text-white">
                  <span className="text-[8px] font-mono uppercase tracking-widest text-[#A38D6D] font-bold block mb-1">
                    Карточка объекта
                  </span>
                  <h3 className="text-xl font-serif font-bold leading-tight">
                    {selectedProp.name}
                  </h3>
                  <p className="text-[10px] text-gray-300 font-mono mt-0.5 uppercase tracking-wide">
                    {[selectedProp.city, selectedProp.country, selectedProp.type].filter(Boolean).join(' • ') || 'Токенизированный актив RWA'}
                  </p>
                </div>
              </div>

              {/* Navigation Sub-Tabs inside property detail */}
              <div className="flex border-b border-gray-150 bg-[#FBFBFA] shrink-0 font-semibold uppercase tracking-wider font-mono">
                {[
                  { id: 'info', label: 'Об объекте' },
                  { id: 'docs', label: 'Документы' },
                  { id: 'holders', label: 'Доли инвесторов' }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveSubTab(tab.id)}
                    className={`flex-1 py-3.5 text-center border-b-2 text-[10px] sm:text-[11px] transition-all cursor-pointer ${
                      activeSubTab === tab.id
                        ? 'border-[#A38D6D] text-[#A38D6D] bg-white font-bold'
                        : 'border-transparent text-gray-400 hover:text-gray-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Sub-Tab content scrolls */}
              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                
                {/* TAB 1: OBJECT INFO (данные, заданные при создании) */}
                {activeSubTab === 'info' && (
                  <div className="space-y-7">
                    {/* Характеристики помещения — только у юнитов здания. */}
                    {selectedProp.unitType && (
                      <div>
                        <h4 className="text-sm font-serif font-bold text-gray-900 mb-3">Помещение</h4>

                        {/* Which building this unit belongs to — the card is opened from the list, so
                            the grouping context is otherwise lost once the panel covers it. */}
                        {selectedProp.buildingId && buildingNames[selectedProp.buildingId] && (
                          <p className="flex items-center gap-1.5 text-[11px] text-gray-600 mb-3">
                            <Building size={12} className="text-[#A38D6D]" />
                            В здании
                            <span className="font-bold text-gray-900">{buildingNames[selectedProp.buildingId]}</span>
                          </p>
                        )}

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Тип</span>
                            <span className="text-sm font-bold text-gray-900">{UNIT_TYPE_LABELS[selectedProp.unitType] || '—'}</span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Номер / этаж</span>
                            <span className="text-sm font-bold font-mono text-gray-900">
                              {selectedProp.unitNumber || '—'}
                              {selectedProp.floorNumber != null ? ` / ${selectedProp.floorNumber}` : ''}
                            </span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            {/* Для паркинга комнатности не бывает — на её месте стоит адрес места. */}
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">
                              {isParkingUnitType(selectedProp.unitType) ? 'Секция / ряд / место' : 'Комнатность'}
                            </span>
                            <span className="text-sm font-bold font-mono text-gray-900">
                              {isParkingUnitType(selectedProp.unitType)
                                ? formatParkingSpot(selectedProp)
                                : selectedProp.roomCount ? `${selectedProp.roomCount}-комн.` : '—'}
                            </span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Площадь</span>
                            <span className="text-sm font-bold font-mono text-gray-900">
                              {selectedProp.totalAreaSqM ? `${Number(selectedProp.totalAreaSqM).toFixed(2)} м²` : '—'}
                            </span>
                          </div>
                        </div>

                        <RoomBreakdown rooms={selectedProp.rooms} totalAreaSqM={selectedProp.totalAreaSqM} />
                      </div>
                    )}

                    {selectedProp.description && (
                      <div>
                        <h4 className="text-sm font-serif font-bold text-gray-900 mb-2">Описание объекта</h4>
                        <p className="text-sm text-gray-600 leading-relaxed">{selectedProp.description}</p>
                      </div>
                    )}

                    {selectedProp.tokenPrice != null && (
                      <div>
                        <h4 className="text-sm font-serif font-bold text-gray-900 mb-3">Токенизация</h4>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Цена токена</span>
                            <span className="text-sm font-bold font-mono text-gray-900">{formatMoney(selectedProp.tokenPrice, selectedProp.currency)}</span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Доступно</span>
                            <span className="text-sm font-bold font-mono text-gray-900">{formatTokens(selectedProp.availableTokens)}</span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Всего токенов</span>
                            <span className="text-sm font-bold font-mono text-gray-900">{formatTokens(selectedProp.totalTokens)}</span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Валюта</span>
                            <span className="text-sm font-bold font-mono text-gray-900">{selectedProp.currency || '—'}</span>
                          </div>
                          <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                            <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Минимальная покупка</span>
                            <span className="text-sm font-bold font-mono text-gray-900">
                              {formatTokens(selectedProp.minPurchaseTokens ?? 1)}
                            </span>
                            <span className="block text-xs text-gray-500 mt-0.5">
                              {formatMoney(
                                selectedProp.minPurchaseAmount
                                  ?? (selectedProp.minPurchaseTokens ?? 1) * (selectedProp.tokenPrice ?? 0),
                                selectedProp.currency,
                              )}
                            </span>
                          </div>
                          {/* Площадь на токен — расчётный эквивалент рядом с количеством. Единица
                              выпуска это доля, а не метр: подписано, чтобы их не путали. */}
                          {selectedProp.areaPerTokenSqM != null && (
                            <div className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                              <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Эквивалент 1 токена</span>
                              <span className="text-sm font-bold font-mono text-gray-900">
                                ≈ {Number(selectedProp.areaPerTokenSqM).toLocaleString('ru-RU', { maximumFractionDigits: 4 })} м²
                              </span>
                              <span className="block text-xs text-gray-500 mt-0.5">расчётно</span>
                            </div>
                          )}
                        </div>

                        {/* Sold progress + offering controls (pause / resume) */}
                        {selectedProp.totalTokens != null && selectedProp.totalTokens > 0 && (() => {
                          const sold = Math.max(0, Math.min(100,
                            ((selectedProp.totalTokens - (selectedProp.availableTokens ?? selectedProp.totalTokens)) / selectedProp.totalTokens) * 100));
                          const paused = isPaused(selectedProp);
                          return (
                            <div className="mt-4">
                              <div className="flex justify-between items-center text-[10px] font-mono mb-1">
                                <span className="uppercase tracking-wider text-gray-400 font-semibold">Продано долей</span>
                                <span className="font-bold text-gray-700">{sold.toFixed(2)}%</span>
                              </div>
                              <div className="w-full bg-gray-100 h-2 rounded overflow-hidden">
                                <div className="h-full bg-[#A38D6D] transition-all duration-500" style={{ width: `${sold}%` }} />
                              </div>

                              {selectedProp.status === 'active' && (
                                <div className="mt-3">
                                  {paused ? (
                                    <button
                                      onClick={() => handleTogglePause(selectedProp)}
                                      className="w-full flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white py-2 rounded text-[10px] uppercase font-bold tracking-widest transition-all cursor-pointer"
                                    >
                                      <Play size={12} />
                                      <span>Начать</span>
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => handleTogglePause(selectedProp)}
                                      className="w-full flex items-center justify-center gap-1.5 bg-white hover:bg-amber-50 text-amber-700 border border-amber-200 py-2 rounded text-[10px] uppercase font-bold tracking-widest transition-all cursor-pointer"
                                    >
                                      <Pause size={12} />
                                      <span>Приостановить</span>
                                    </button>
                                  )}
                                  {paused && (
                                    <p className="text-[9px] font-mono text-amber-600 mt-1.5 text-center">Продажи приостановлены</p>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {/* Расписание размещения и два ответа на недособранную цель. Только для
                            объектов с бэкенда: у локальных записей нет id, по которому бить в API. */}
                        {selectedProp._source === 'api' && (
                          <PlacementPanel property={selectedProp} onChanged={onRefreshProperties} />
                        )}
                      </div>
                    )}

                    {(selectedProp.address || selectedProp.type || selectedProp.city ||
                      selectedProp.developer || selectedProp.floors || selectedProp.completionYear) && (
                      <div>
                        <h4 className="text-sm font-serif font-bold text-gray-900 mb-3">Характеристики объекта</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
                          {selectedProp.address && (
                            <div className="sm:col-span-2 border-b border-gray-100 pb-2.5">
                              <span className="text-[10px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Полный адрес</span>
                              <span className="text-sm font-semibold text-gray-900 flex items-center gap-1.5">
                                <MapPin size={14} className="text-[#A38D6D] shrink-0" /> {selectedProp.address}
                              </span>
                            </div>
                          )}

                          {selectedProp.type && (
                            <div className="border-b border-gray-100 pb-2.5">
                              <span className="text-[10px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Тип недвижимости</span>
                              <span className="text-sm font-semibold text-gray-900">{selectedProp.type}</span>
                            </div>
                          )}

                          {(selectedProp.city || selectedProp.country) && (
                            <div className="border-b border-gray-100 pb-2.5">
                              <span className="text-[10px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Город / Страна</span>
                              <span className="text-sm font-semibold text-gray-900">{[selectedProp.city, selectedProp.country].filter(Boolean).join(', ')}</span>
                            </div>
                          )}

                          {selectedProp.developer && (
                            <div className="border-b border-gray-100 pb-2.5">
                              <span className="text-[10px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Застройщик</span>
                              <span className="text-sm font-semibold text-gray-900">{selectedProp.developer}</span>
                            </div>
                          )}

                          {selectedProp.floors && (
                            <div className="border-b border-gray-100 pb-2.5">
                              <span className="text-[10px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Этажность</span>
                              <span className="text-sm font-semibold text-gray-900">{selectedProp.floors} эт.</span>
                            </div>
                          )}

                          {selectedProp.completionYear && (
                            <div className="border-b border-gray-100 pb-2.5">
                              <span className="text-[10px] uppercase text-gray-400 font-bold tracking-wider block mb-1">Год постройки</span>
                              <span className="text-sm font-semibold text-gray-900">{selectedProp.completionYear}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 2: LEGAL & FINANCIAL DOCUMENTS */}
                {activeSubTab === 'docs' && (
                  <div className="space-y-6">
                    <div>
                      <h4 className="text-xs uppercase tracking-wider text-gray-500 font-bold mb-3 font-mono">Документы объекта недвижимости</h4>
                      <div className="space-y-2">
                        {(() => {
                          // Backend docs (persisted) + any local demo docs for this object.
                          const apiDocs = (selectedProp.documents || []).map((d) => ({
                            id: d.id,
                            // displayName — название, а если его не давали, имя файла. Считает бэкенд.
                            title: d.displayName || d.fileName || 'Документ',
                            category: d.category,
                            url: d.url,
                            _api: true,
                          }));
                          const localDocs = documents
                            .filter((d) => d.propertyId === selectedProp.id)
                            .map((d) => ({ id: d.id, title: d.title, category: d.category, fileSize: d.fileSize, status: d.status }));
                          const allDocs = [...apiDocs, ...localDocs];
                          if (allDocs.length === 0) {
                            return <p className="text-xs text-gray-400 italic py-4">Документы еще не загружены для этого объекта.</p>;
                          }
                          return allDocs.map((doc) => (
                            <div key={doc.id} className="flex justify-between items-center p-3 border border-gray-100 rounded hover:bg-[#FBFBFA] transition-all">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <FileText size={16} className="text-[#A38D6D] shrink-0" />
                                <div className="truncate text-xs">
                                  {safeUrl(doc.url) ? (
                                    <a href={safeUrl(doc.url)} target="_blank" rel="noreferrer" className="font-bold text-gray-900 block truncate hover:text-[#A38D6D] hover:underline">{doc.title}</a>
                                  ) : (
                                    <span className="font-bold text-gray-900 block truncate">{doc.title}</span>
                                  )}
                                  <span className="text-xs text-gray-500">
                                    {doc._api
                                      ? 'Сохранён на сервере'
                                      : `Категория: ${(doc.category || '').toUpperCase()} • Размер: ${doc.fileSize}`}
                                  </span>
                                </div>
                              </div>
                              <div className="flex gap-2 shrink-0 items-center">
                                {/* Вид документа — рядом с именем: юрист ищет выписку из Кадастра
                                    по виду, а не по тому, как файл назвал сканер. */}
                                {DOCUMENT_CATEGORY_LABELS[doc.category] && (
                                  <span className="text-[8px] font-mono uppercase font-bold text-[#A38D6D] bg-[#A38D6D]/10 border border-[#A38D6D]/20 px-2 py-0.5 rounded whitespace-nowrap">
                                    {DOCUMENT_CATEGORY_LABELS[doc.category]}
                                  </span>
                                )}
                                {!doc._api && doc.status && (
                                  <span className="text-[8px] font-mono uppercase font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded">
                                    {doc.status}
                                  </span>
                                )}
                                <button
                                  onClick={() => handleDeleteDocument(doc)}
                                  className="p-1 text-gray-400 hover:text-rose-600 rounded"
                                  title="Удалить"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>
                          ));
                        })()}
                      </div>
                    </div>

                    {/* Simulation Upload document form */}
                    <div className="border-t border-gray-100 pt-5 text-xs">
                      <h5 className="font-serif font-bold text-gray-900 mb-2">Загрузить новый документ (PDF / DOC)</h5>
                      <form onSubmit={handleAddDocument} className="space-y-3">
                        {docSuccess && (
                          <p className="text-[10px] font-mono font-bold text-emerald-600">✓ Документ загружен на сервер!</p>
                        )}
                        {docError && (
                          <p className="text-[10px] font-mono font-bold text-rose-600">⚠ {docError}</p>
                        )}
                        {/* Название и вид документа. Без них список превращается в набор имён
                            файлов, и техпаспорт от графика работ не отличить. */}
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            placeholder="Название документа (необязательно)"
                            value={docTitle}
                            onChange={(e) => setDocTitle(e.target.value)}
                            className="flex-1 p-2 border border-gray-200 rounded text-xs bg-white text-gray-900 focus:outline-none focus:border-[#A38D6D]"
                          />
                          <select
                            value={docCategory}
                            onChange={(e) => setDocCategory(e.target.value)}
                            className="p-2 border border-gray-200 rounded text-xs bg-white text-gray-900 focus:outline-none focus:border-[#A38D6D] sm:w-44 shrink-0"
                          >
                            {DOCUMENT_CATEGORIES.map(({ value, label }) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                        </div>
                        <label className="flex items-center gap-2 p-2 border border-dashed border-gray-300 hover:border-[#A38D6D] rounded cursor-pointer text-gray-500 hover:text-[#A38D6D] transition-colors">
                          <Upload size={13} className="shrink-0" />
                          <span className="truncate">{docFile ? docFile.name : 'Выберите файл (PDF, DOC, DOCX, XLSX…)'}</span>
                          <input
                            type="file"
                            accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"
                            onChange={(e) => { setDocFile(e.target.files?.[0] || null); setDocError(''); }}
                            className="hidden"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={!docFile || docUploading}
                          className="flex items-center gap-1.5 bg-[#111111] hover:bg-[#A38D6D] text-white py-2 px-4 rounded text-[9px] uppercase tracking-widest font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <Upload size={12} />
                          <span>{docUploading ? 'Загрузка…' : 'Загрузить на сервер'}</span>
                        </button>
                      </form>
                    </div>
                  </div>
                )}

                {/* TAB: PUBLISH NEWS & REPORT */}
                {/* TAB: SHAREHOLDERS LIST (real investments from backend, demo fallback) */}
                {activeSubTab === 'holders' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs uppercase tracking-wider text-gray-500 font-bold font-mono">Распределение долей инвесторов</h4>
                      {holdersLoading && (
                        <span className="text-[9px] font-mono text-gray-400 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#A38D6D] animate-pulse" /> загрузка…
                        </span>
                      )}
                    </div>

                    {!holdersLoading && holders === null && holdersError && (
                      <div className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                        ⚠ {holdersError} — держатели не загружены
                      </div>
                    )}

                    {holders !== null ? (
                      // ----- Real data from GET /properties/{id}/investments -----
                      <div className="space-y-3 font-mono">
                        {holders.map((h) => {
                          const weight =
                            h.sharePercent != null
                              ? h.sharePercent
                              : h.tokens != null && selectedProp.totalTokens
                                ? (h.tokens / selectedProp.totalTokens) * 100
                                : null;
                          return (
                            <div key={h.id} className="flex justify-between items-center p-3 border border-gray-50 bg-[#FBFBFA] rounded text-xs">
                              <div className="text-left min-w-0">
                                <span className="font-bold text-gray-900 block font-serif truncate">{h.name}</span>
                                {h.walletAddress && (
                                  <span className="text-xs text-gray-500 truncate max-w-[220px] block">{h.walletAddress}</span>
                                )}
                              </div>
                              <div className="text-right shrink-0">
                                <span className="font-bold text-[#A38D6D] block">
                                  {h.tokens != null ? `${h.tokens.toLocaleString()} токенов` : formatMoney(h.amount, h.currency)}
                                </span>
                                <span className="text-[10px] text-gray-500 block">
                                  {weight != null ? `Доля: ${weight.toFixed(2)}%` : h.status || ''}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                        {holders.length === 0 && (
                          <p className="text-xs text-gray-400 italic py-4">Инвесторы еще не приобрели доли в этом объекте.</p>
                        )}
                      </div>
                    ) : (
                      // ----- Demo fallback (endpoint unavailable) -----
                      <div className="space-y-3 font-mono">
                        {investors.filter(inv => inv.holdings.some(h => h.propertyId === selectedProp.id)).map(inv => {
                          const holding = inv.holdings.find(h => h.propertyId === selectedProp.id);
                          const weight = selectedProp.currentValuation > 0
                            ? ((holding.tokensOwned * selectedProp.tokenPrice) / selectedProp.currentValuation) * 100
                            : 0;
                          return (
                            <div key={inv.id} className="flex justify-between items-center p-3 border border-gray-50 bg-[#FBFBFA] rounded text-xs">
                              <div className="text-left">
                                <span className="font-bold text-gray-900 block font-serif">{inv.name}</span>
                                <span className="text-xs text-gray-500 truncate max-w-[220px] block">{inv.walletAddress}</span>
                              </div>
                              <div className="text-right">
                                <span className="font-bold text-[#A38D6D] block">{holding.tokensOwned.toLocaleString()} ATR-S</span>
                                <span className="text-[10px] text-gray-500 block">Доля: {weight.toFixed(2)}%</span>
                              </div>
                            </div>
                          );
                        })}
                        {investors.filter(inv => inv.holdings.some(h => h.propertyId === selectedProp.id)).length === 0 && (
                          <p className="text-xs text-gray-400 italic py-4">Инвесторы еще не приобрели доли в этом объекте.</p>
                        )}
                      </div>
                    )}
                  </div>
                )}

              </div>

              {/* Modal Actions */}
              <div className="bg-gray-50 border-t border-gray-150 p-4 shrink-0 flex gap-3 text-xs">
                <button
                  onClick={() => setSelectedProp(null)}
                  className="flex-1 bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 font-bold uppercase tracking-widest py-2.5 rounded transition-all text-center cursor-pointer"
                >
                  Закрыть карточку
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* CREATE / EDIT PROPERTY FORM MODAL */}
      <AnimatePresence>
        {showFormModal && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs z-50 overflow-y-auto">
            <div className="flex min-h-full items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white border border-gray-200 shadow-2xl max-w-3xl w-full p-6 text-left relative rounded-lg my-8"
            >
              <div className="border-b border-gray-150 pb-3 mb-4">
                <span className="text-[8px] uppercase tracking-widest text-[#A38D6D] font-bold block">Кадастровый реестр</span>
                <h3 className="text-lg font-serif font-bold text-gray-900 mt-0.5">
                  {formMode === 'create'
                    ? 'Зарегистрировать здание и помещения в нём'
                    : formMode === 'addUnits'
                      ? `Добавить помещения — ${unitsTarget?.name || ''}`
                      : formMode === 'editBuilding'
                        ? `Редактировать здание — ${unitsTarget?.name || ''}`
                        : `Редактировать помещение — ${formData.name || ''}`}
                </h3>
                {/* Помещение правится отдельно от здания: город, адрес, застройщик, этажность и
                    состояние стройки — у здания, кнопка «Изменить» в его шапке. */}
                {formMode === 'edit' && formData.buildingId && (
                  <p className="text-[10px] text-gray-500 mt-1">
                    Здание: {buildingNames[formData.buildingId] || '—'}. Данные здания меняются в карточке здания.
                  </p>
                )}
              </div>

              <form onSubmit={handleSaveForm} onInvalidCapture={(e) => { const t = e.target.closest?.('[data-tab]')?.dataset.tab; if (t) setFormTab(t); }} className="space-y-5 text-sm">
                {formTabs.length > 1 && (
                  <div className="sticky top-0 z-10 -mx-6 px-6 bg-white border-b border-gray-200 flex gap-1 overflow-x-auto">
                    {formTabs.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setFormTab(t.id)}
                        className={`px-3 py-2.5 text-sm whitespace-nowrap border-b-2 -mb-px cursor-pointer transition-colors ${
                          formTab === t.id
                            ? 'border-gray-900 text-gray-900 font-semibold'
                            : 'border-transparent text-gray-500 hover:text-gray-800'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                )}
                
                <div data-tab="main" className={formTab === 'main' ? 'space-y-5' : 'hidden'}>
                {/* General Data */}
                {/* Паспорт здания. В режиме «добавить помещения» здание уже заведено — его поля
                    (и required среди них) прятать обязательно, иначе форма не даст отправить себя. */}
                {formMode !== 'addUnits' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">
                      {isBuildingForm ? 'Название здания' : 'Название помещения'}
                    </label>
                    <input 
                      type="text" required placeholder={isBuildingForm ? 'Например: ЖК Ала-Тоо, блок B' : 'Например: Офис 12'}
                      value={formData.name} onChange={(e) => setFormData({...formData, name: e.target.value})}
                      className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                    />
                  </div>

                  {/* Дальше — поля здания. У помещения их нет: бэкенд берёт их со здания, и при
                      правке помещения они никуда не отправлялись — правка молча терялась. */}
                  {isBuildingForm && (<>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">Тип недвижимости</label>
                    <select
                      required
                      value={formData.type} onChange={(e) => setFormData({...formData, type: e.target.value})}
                      className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                    >
                      <option value="Жилая недвижимость">Жилая недвижимость</option>
                      <option value="Коммерческая недвижимость">Коммерческая недвижимость</option>
                      <option value="Бизнес-центр">Бизнес-центр</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">Город</label>
                    <input
                      type="text" placeholder="Например: Бишкек" list="kg-cities"
                      value={formData.city}
                      onChange={(e) => {
                        setFormData({...formData, city: e.target.value});
                        // Подсказки прежнего города больше не к месту.
                        setAddrSuggestions([]);
                        setAddrOpen(false);
                      }}
                      className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                    />
                    {/* Подсказка, а не ограничение: можно вписать и село — границы найдутся так же. */}
                    <datalist id="kg-cities">
                      {KG_CITIES.map((c) => <option key={c} value={c} />)}
                    </datalist>
                  </div>

                  {/* У строящегося здания года постройки ещё нет — вместо него срок ввода ниже. */}
                  {formData.buildStatus !== 'under_construction' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">Год постройки</label>
                    <input
                      type="number" min="1800" max="2100" placeholder="Например: 2020"
                      value={formData.completionYear ?? ''} onChange={(e) => setFormData({...formData, completionYear: e.target.value})}
                      className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                    />
                  </div>
                  )}
                  </>)}
                </div>
                )}

                </div>
                <div data-tab="main" className={formTab === 'main' ? 'space-y-5' : 'hidden'}>
                {/* Address, Developer, Floors, Description */}
                {formMode !== 'addUnits' && (
                <div className="space-y-4">
                  {isBuildingForm && (<>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">Адрес объекта</label>
                    <div className="relative">
                      <input
                        type="text" placeholder="Улица и дом: Аалы Токомбаева 21/5А"
                        autoComplete="off"
                        onKeyDown={handleAddrKeyDown}
                        value={formData.address || ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          setFormData((prev) => ({ ...prev, address: v }));
                          fetchAddrSuggestions(v);
                        }}
                        onFocus={() => { if (addrSuggestions.length) setAddrOpen(true); }}
                        onBlur={() => setTimeout(() => setAddrOpen(false), 150)}
                        className="w-full p-3 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                      />
                      {addrLoading && (
                        <span className="absolute right-3 top-3.5 w-2 h-2 rounded-full bg-[#A38D6D] animate-pulse" />
                      )}
                      {addrOpen && addrSuggestions.length > 0 && (
                        <ul className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded shadow-lg max-h-60 overflow-y-auto">
                          {addrSuggestions.map((s, i) => (
                            <li key={s.id}>
                              <button
                                type="button"
                                onMouseDown={(e) => { e.preventDefault(); pickAddress(s); }}
                                onMouseEnter={() => setAddrActive(i)}
                                className={`w-full text-left px-3 py-2 border-b border-gray-50 last:border-0 flex items-start gap-2 ${
                                  i === addrActive ? 'bg-[#FAF8F3]' : 'bg-white'
                                }`}
                              >
                                <MapPin size={12} className="text-[#A38D6D] mt-0.5 shrink-0" />
                                <span className="min-w-0">
                                  <span className="block text-[12px] text-gray-900 leading-snug truncate">{s.title}</span>
                                  {s.subtitle && (
                                    <span className="block text-[10px] text-gray-400 leading-snug truncate">{s.subtitle}</span>
                                  )}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1.5">Застройщик</label>
                      <input
                        type="text" placeholder="Например: Helvetia Development AG"
                        value={formData.developer || ''} onChange={(e) => setFormData({...formData, developer: e.target.value})}
                        className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1.5">Этажность</label>
                      <input
                        type="number" min="1" placeholder="Например: 5"
                        value={formData.floors ?? ''} onChange={(e) => setFormData({...formData, floors: e.target.value})}
                        className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                      />
                    </div>
                  </div>
                  </>)}

                  {/* Состояние здания — только при регистрации здания. Помещения наследуют всё это,
                      если у самого помещения своё значение не указано. */}
                  {isBuildingForm && (
                    <div className="space-y-4 border border-gray-100 rounded p-3 bg-[#FAF8F3]/40">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Здание</label>
                        <div className="flex flex-wrap gap-2">
                          {BUILD_STATUSES.map(({ value, label }) => {
                            const active = formData.buildStatus === value;
                            return (
                              <button
                                key={value}
                                type="button"
                                // Повторный клик снимает выбор: «не указано» тоже ответ.
                                onClick={() => setFormData({ ...formData, buildStatus: active ? '' : value })}
                                className={`px-3 py-1.5 rounded-sm border text-[9px] uppercase font-bold tracking-wider cursor-pointer ${
                                  active ? 'border-[#A38D6D] bg-[#A38D6D]/10 text-[#A38D6D]' : 'border-gray-200 bg-white text-gray-400 hover:text-gray-600'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {formData.buildStatus === 'under_construction' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1.5">Стадия стройки</label>
                            <select
                              value={formData.constructionStage || ''}
                              onChange={(e) => setFormData({ ...formData, constructionStage: e.target.value })}
                              className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                            >
                              {/* Не выбрано — уходит как «Строительство»: здание отмечено строящимся. */}
                              <option value="">Не указана</option>
                              {Object.entries(CONSTRUCTION_STAGE_LABELS)
                                .filter(([value]) => value !== 'commissioned')
                                .map(([value, label]) => (
                                  <option key={value} value={value}>{label}</option>
                                ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1.5">Окончание стройки</label>
                            <input
                              type="date"
                              value={formData.plannedCompletionDate || ''}
                              onChange={(e) => setFormData({ ...formData, plannedCompletionDate: e.target.value })}
                              className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1.5">Точность срока</label>
                            <select
                              value={formData.plannedCompletionPrecision || 'day'}
                              onChange={(e) => setFormData({ ...formData, plannedCompletionPrecision: e.target.value })}
                              className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                            >
                              {COMPLETION_PRECISIONS.map(({ value, label }) => (
                                <option key={value} value={value}>{label}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">Общая площадь здания, м²</label>
                          <input
                            type="number" min="0" step="0.01" placeholder="Например: 19545.70"
                            value={formData.buildingTotalAreaSqM ?? ''}
                            onChange={(e) => setFormData({ ...formData, buildingTotalAreaSqM: e.target.value })}
                            className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">
                            {formData.buildStatus === 'under_construction' ? 'Предусмотрено проектом' : 'В здании есть'}
                          </label>
                          <div className="flex flex-wrap gap-x-4 gap-y-2 pt-2">
                            {BUILDING_AMENITIES.map(({ key, label }) => (
                              <label key={key} className="inline-flex items-center gap-1.5 text-gray-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={!!formData[key]}
                                  onChange={(e) => setFormData({ ...formData, [key]: e.target.checked })}
                                  className="accent-[#A38D6D]"
                                />
                                {label}
                              </label>
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Тот же трёхпозиционный выбор, что и у помещения: «не проверяли» — не «свободен». */}
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Обременения и аресты (по данным Кадастра)</label>
                        <div className="flex flex-wrap gap-2">
                          {ENCUMBRANCE_STATES.map(({ value, label, tone }) => {
                            const active = formData.isFreeOfEncumbrances === value;
                            return (
                              <button
                                key={String(value)}
                                type="button"
                                // Новый результат — новая дата проверки: старая дата под новым вердиктом
                                // утверждала бы, что его установили тогда.
                                onClick={() => setFormData({
                                  ...formData,
                                  isFreeOfEncumbrances: value,
                                  encumbranceCheckedAtUtc: value === formData.isFreeOfEncumbrances
                                    ? formData.encumbranceCheckedAtUtc
                                    : null,
                                })}
                                className={`px-3 py-1.5 rounded-sm border text-[9px] uppercase font-bold tracking-wider cursor-pointer ${
                                  active ? tone : 'border-gray-200 bg-white text-gray-400 hover:text-gray-600'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">
                      {isBuildingForm ? 'Описание здания' : 'Описание помещения'}
                    </label>
                    <textarea
                      rows={3} placeholder="Краткое описание объекта, его особенности и инвестиционная привлекательность..."
                      value={formData.description || ''} onChange={(e) => setFormData({...formData, description: e.target.value})}
                      className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white resize-none"
                    />
                  </div>
                </div>
                )}

                </div>
                <div data-tab="main" className={formTab === 'main' ? 'space-y-5' : 'hidden'}>
                {/* Status (экономика задаётся в параметрах выпуска). У здания своего статуса нет —
                    при правке здания он нужен только новым помещениям, если их добавляют. */}
                {(formMode !== 'editBuilding' || formUnits.length > 0) && (
                <div className="border-t border-gray-100 pt-4">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1.5">
                      {formMode === 'editBuilding'
                        ? 'Стартовый статус новых помещений'
                        : formMode === 'create' || formMode === 'addUnits'
                          ? 'Стартовый статус помещений'
                          : 'Статус помещения'}
                    </label>
                    <select
                      value={formData.status} onChange={(e) => setFormData({...formData, status: e.target.value})}
                      className="w-full p-2.5 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-semibold"
                    >
                      <option value="draft">Черновик (Draft) — только для админов</option>
                      <option value="coming_soon">Скоро в продаже (Coming soon)</option>
                      <option value="active">Открыт к покупке (Open)</option>
                      <option value="archived">Распродан / Погашен (Completed)</option>
                    </select>
                  </div>
                </div>
                )}

                </div>
                <div data-tab="units" className={formTab === 'units' ? 'space-y-5' : 'hidden'}>
                {/* Помещения, которые уже есть в здании, — при его правке. Каждое правится своей
                    формой: у помещения свой выпуск, свои фото и документы. */}
                {formMode === 'editBuilding' && (
                  <div className="border-t border-gray-100 pt-4">
                    <span className="block text-sm font-semibold text-gray-900 mb-2">
                      Помещения в здании ({editBuildingUnits.length})
                    </span>
                    {editBuildingUnits.length === 0 ? (
                      <p className="text-[10px] text-gray-400 font-mono">Помещений пока нет — добавьте ниже.</p>
                    ) : (
                      <div className="divide-y divide-gray-100 border border-gray-100 rounded">
                        {editBuildingUnits.map((u) => (
                          <div key={u.id} className="flex items-center justify-between gap-3 px-3 py-2">
                            <div className="min-w-0">
                              <span className="block text-[11px] font-bold text-gray-900 truncate">{u.name}</span>
                              <span className="block text-[9px] font-mono text-gray-500">
                                {[UNIT_TYPE_LABELS[u.unitType], u.totalAreaSqM ? `${u.totalAreaSqM} м²` : null,
                                  STATUS_LABELS[u.status] || u.status].filter(Boolean).join(' · ')}
                              </span>
                            </div>
                            <button
                              type="button"
                              // Переход к форме помещения. Несохранённые правки здания при этом теряются —
                              // сохраните здание до перехода.
                              onClick={(e) => handleOpenEdit(u, e)}
                              className="flex items-center gap-1.5 border border-gray-200 text-gray-600 hover:text-[#A38D6D] hover:border-[#A38D6D] px-2.5 py-1 rounded text-[9px] uppercase font-bold tracking-wider cursor-pointer shrink-0"
                            >
                              <Edit3 size={10} />
                              <span>Изменить</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                </div>
                <div data-tab="units" className={formTab === 'units' ? 'space-y-5' : 'hidden'}>
                {/* Помещения внутри здания. Каждое — отдельный выпуск токенов на бэке. */}
                {(formMode === 'create' || formMode === 'addUnits' || formMode === 'editBuilding') && (
                  <div className="border-t border-gray-100 pt-4">
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div>
                        <span className="block text-sm font-semibold text-gray-900">
                          {formMode === 'create' ? 'Помещения в объекте (обязательно)' : 'Новые помещения'}
                        </span>
                        <p className="text-xs text-gray-500 mt-1">
                          {formMode !== 'create'
                            ? 'Добавятся к тем, что уже есть в здании. Город, застройщик, стадия и галочки берутся из карточки здания.'
                            : 'Здание само токенов не выпускает — выпуск идёт на каждую квартиру и гараж отдельно.'}
                        </p>
                      </div>
                      <span className="text-[9px] font-mono text-gray-500 shrink-0 pt-0.5">
                        {formUnits.length} шт.
                      </span>
                    </div>

                    {/* Кнопки НАД списком: список карточек длинный, и кнопки под ним уезжали
                        за пределы экрана — чтобы добавить второе помещение, приходилось
                        прокручивать всю форму до конца. */}
                    <div className="flex flex-wrap gap-2 mb-3">
                      {UNIT_KINDS.map((kind) => (
                        <button
                          key={kind.id}
                          type="button"
                          onClick={() => setFormUnits((prev) => [...prev, newUnit(kind.defaultType)])}
                          className="flex items-center gap-1.5 border border-gray-300 text-gray-600 hover:border-[#A38D6D] hover:text-[#A38D6D] px-3 py-2 rounded text-[9px] uppercase font-bold tracking-widest transition-all cursor-pointer"
                        >
                          <Plus size={11} />
                          {kind.buttonLabel}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-4">
                      {formUnits.map((unit, idx) => (
                        <UnitCard
                          key={unit.key}
                          unit={unit}
                          index={idx}
                          currencyLabel="сом"
                          onChange={(next) =>
                            setFormUnits((prev) => prev.map((u, i) => (i === idx ? next : u)))
                          }
                          onRemove={() => setFormUnits((prev) => prev.filter((_, i) => i !== idx))}
                        />
                      ))}
                    </div>

                    {/* При правке здания помещения уже есть (список выше) — новые необязательны. */}
                    {formUnits.length === 0 && formMode !== 'editBuilding' && (
                      <p className="text-[10px] text-amber-600 font-mono py-3">
                        Ни одного помещения — добавьте хотя бы одно, иначе выпускать нечего.
                      </p>
                    )}

                  </div>
                )}

                </div>
                <div data-tab="main" className={formTab === 'main' ? 'space-y-5' : 'hidden'}>
                {/* Условия выпуска. Меняются, пока помещение в черновике или «скоро» и ничего не
                    продано; после открытия продаж — только просмотр: это условия, на которых
                    уже покупают. Разрешение приходит с бэкенда (issueTermsEditable). */}
                {formMode === 'edit' && (
                  <div className="border-t border-gray-100 pt-4 space-y-3">
                    <span className="block text-sm font-semibold text-gray-900">
                      Условия выпуска
                    </span>
                    {!formData.issueTermsEditable && (
                      <p className="text-[10px] text-gray-500">
                        Продажи уже открыты (или есть заявки / задеплоен контракт) — условия выпуска не меняются.
                      </p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {[
                        { key: 'tokenPrice', label: `Цена токена (${formData.currency || 'KGS'})`, step: '0.01' },
                        { key: 'totalTokens', label: 'Всего токенов', step: '1' },
                        { key: 'totalValue', label: `Стоимость (${formData.currency || 'KGS'})`, step: '0.01' },
                        { key: 'minPurchaseTokens', label: 'Мин. покупка, токенов', step: '1' },
                      ].map(({ key, label, step }) => (
                        <div key={key}>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">{label}</label>
                          <input
                            type="number" min={key === 'minPurchaseTokens' || key === 'totalTokens' ? 1 : 0} step={step}
                            disabled={!formData.issueTermsEditable}
                            placeholder={key === 'totalValue'
                              ? String((Number(formData.tokenPrice) || 0) * (Number(formData.totalTokens) || 0) || '')
                              : ''}
                            value={formData[key] ?? ''}
                            onChange={(e) => setFormData({ ...formData, [key]: e.target.value })}
                            className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono disabled:bg-gray-50 disabled:text-gray-400"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                </div>
                <div data-tab="specs" className={formTab === 'specs' ? 'space-y-5' : 'hidden'}>
                {/* Характеристики помещения — при редактировании отдельного выпуска. */}
                {formMode === 'edit' && (
                  <div className="border-t border-gray-100 pt-4 space-y-3">
                    <span className="block text-sm font-semibold text-gray-900">
                      Характеристики помещения
                    </span>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Тип</label>
                        <select
                          value={formData.unitType || ''}
                          onChange={(e) => setFormData({ ...formData, unitType: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                        >
                          <option value="">— не указан —</option>
                          {Object.entries(UNIT_TYPE_LABELS).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Номер</label>
                        <input
                          type="text" placeholder="12 / Г-4"
                          value={formData.unitNumber || ''}
                          onChange={(e) => setFormData({ ...formData, unitNumber: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Этаж</label>
                        <input
                          type="number"
                          value={formData.floorNumber ?? ''}
                          onChange={(e) => setFormData({ ...formData, floorNumber: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                      {!isParkingUnitType(formData.unitType) && (
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">Комнатность</label>
                          <select
                            value={formData.roomCount ?? ''}
                            onChange={(e) => setFormData({ ...formData, roomCount: e.target.value })}
                            className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                          >
                            <option value="">—</option>
                            {[1, 2, 3, 4, 5, 6].map((n) => (
                              <option key={n} value={n}>{n}-комнатный</option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    {/* Место в паркинге: секция-ряд-место вместо комнат. */}
                    {isParkingUnitType(formData.unitType) && (
                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">Секция / блок</label>
                          <input
                            type="text" placeholder="B"
                            value={formData.section || ''}
                            onChange={(e) => setFormData({ ...formData, section: e.target.value })}
                            className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">Ряд</label>
                          <input
                            type="text" placeholder="12"
                            value={formData.row || ''}
                            onChange={(e) => setFormData({ ...formData, row: e.target.value })}
                            className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">Место</label>
                          <input
                            type="text" placeholder="125"
                            value={formData.spot || ''}
                            onChange={(e) => setFormData({ ...formData, spot: e.target.value })}
                            className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Общая площадь, м²</label>
                        <input
                          type="number" min="0" step="0.01" placeholder="128.82"
                          value={formData.totalAreaSqM ?? ''}
                          onChange={(e) => setFormData({ ...formData, totalAreaSqM: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Полезная площадь, м²</label>
                        {/* Бэкенд отклонит полезную больше общей — предупреждаем на месте ввода. */}
                        <input
                          type="number" min="0" step="0.01" placeholder="112.40"
                          value={formData.usableAreaSqM ?? ''}
                          onChange={(e) => setFormData({ ...formData, usableAreaSqM: e.target.value })}
                          className={`w-full p-2 border rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono ${
                            editUsableOverTotal ? 'border-red-400' : 'border-gray-200'
                          }`}
                        />
                        {editUsableOverTotal && (
                          <p className="mt-1 text-[9px] font-bold uppercase tracking-wider text-red-500">
                            Больше общей — не сохранится
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Характеристики карточки (Блок А). Всё необязательно: заполняется тем, что
                        есть на руках, и дополняется по мере поступления от собственника. */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-3">
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Назначение по документам</label>
                        <input
                          type="text" placeholder="Под индивидуальное жилищное строительство"
                          maxLength={256}
                          value={formData.documentedUse ?? ''}
                          onChange={(e) => setFormData({ ...formData, documentedUse: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                        />
                      </div>
                      {PROPERTY_CHARACTERISTICS.map(({ key, label, placeholder, maxLength }) => (
                        <div key={key}>
                          <label className="block text-xs font-medium text-gray-600 mb-1.5">{label}</label>
                          <input
                            type="text" placeholder={placeholder} maxLength={maxLength}
                            value={formData[key] ?? ''}
                            onChange={(e) => setFormData({ ...formData, [key]: e.target.value })}
                            className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                          />
                        </div>
                      ))}
                      <div className="sm:col-span-3">
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Район и окружение</label>
                        <textarea
                          rows={3}
                          placeholder="Южная часть города, рядом центральные инфраструктуры, транспортная доступность…"
                          maxLength={LOCATION_MAX_LENGTH}
                          value={formData.locationDescription ?? ''}
                          onChange={(e) => setFormData({ ...formData, locationDescription: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white resize-y"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Периодичность выплат</label>
                        <select
                          value={formData.payoutFrequency ?? ''}
                          onChange={(e) => setFormData({ ...formData, payoutFrequency: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                        >
                          {PAYOUT_FREQUENCY_OPTIONS.map(({ value, label }) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Разбивка по помещениям: список заменяется целиком при сохранении. */}
                    {!isParkingUnitType(formData.unitType) && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-medium text-gray-600">
                            Разбивка по помещениям
                          </span>
                          <span className="text-[9px] font-mono text-gray-500">
                            Σ {(formData.rooms || []).reduce((acc, r) => acc + (Number(r.areaSqM) || 0), 0).toFixed(2)} м²
                          </span>
                        </div>
                        <div className="space-y-2">
                          {(formData.rooms || []).map((room, ri) => (
                            <div key={ri} className="flex items-center gap-2">
                              <input
                                type="text" placeholder="Кухня+Столовая"
                                value={room.name}
                                onChange={(e) => setFormData({
                                  ...formData,
                                  rooms: formData.rooms.map((r, i) => i === ri ? { ...r, name: e.target.value } : r),
                                })}
                                className="flex-1 p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                              />
                              <input
                                type="number" min="0" step="0.01" placeholder="28.68"
                                value={room.areaSqM}
                                onChange={(e) => setFormData({
                                  ...formData,
                                  rooms: formData.rooms.map((r, i) => i === ri ? { ...r, areaSqM: e.target.value } : r),
                                })}
                                className="w-28 p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                              />
                              <span className="text-[9px] font-mono text-gray-400 w-5">м²</span>
                              <button
                                type="button"
                                onClick={() => setFormData({
                                  ...formData,
                                  rooms: formData.rooms.filter((_, i) => i !== ri),
                                })}
                                className="text-gray-300 hover:text-red-500 cursor-pointer"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setFormData({
                            ...formData,
                            rooms: [...(formData.rooms || []), { name: '', areaSqM: '' }],
                          })}
                          className="mt-2 flex items-center gap-1 text-[9px] uppercase font-bold tracking-wider text-[#A38D6D] hover:text-[#8e7b5e] cursor-pointer"
                        >
                          <Plus size={11} />
                          Добавить помещение
                        </button>
                      </div>
                    )}
                  </div>
                )}

                </div>
                <div data-tab="cadastre" className={formTab === 'cadastre' ? 'space-y-5' : 'hidden'}>
                {formMode === 'edit' && (
                  <div className="space-y-4">
                    {/* Участок и кадастр — то, чем объект опознаётся и сверяется с Кадастром. */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Идент. код участка</label>
                        {/* Код — у участка, кадастровый номер — у построенного объекта. */}
                        <input
                          type="text" placeholder="1-04-13-0033-0135"
                          value={formData.landPlotCode ?? ''}
                          onChange={(e) => setFormData({ ...formData, landPlotCode: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Кадастровый номер</label>
                        <input
                          type="text" placeholder="есть у построенного объекта"
                          value={formData.cadastralNumber ?? ''}
                          onChange={(e) => setFormData({ ...formData, cadastralNumber: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Площадь участка, га</label>
                        <input
                          type="number" min="0" step="0.0001" placeholder="0.72"
                          value={formData.landAreaHectares ?? ''}
                          onChange={(e) => setFormData({ ...formData, landAreaHectares: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Стадия</label>
                        <select
                          value={formData.constructionStage ?? ''}
                          onChange={(e) => setFormData({ ...formData, constructionStage: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                        >
                          <option value="">Не указана</option>
                          {Object.entries(CONSTRUCTION_STAGE_LABELS).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Плановый ввод</label>
                        <input
                          type="date"
                          value={formData.plannedCompletionDate ?? ''}
                          onChange={(e) => setFormData({ ...formData, plannedCompletionDate: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Точность срока</label>
                        <select
                          value={formData.plannedCompletionPrecision || 'day'}
                          onChange={(e) => setFormData({ ...formData, plannedCompletionPrecision: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white"
                        >
                          {COMPLETION_PRECISIONS.map(({ value, label }) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1.5">Готовность, %</label>
                        <input
                          type="number" min="0" max="100" step="1" placeholder="0"
                          value={formData.readinessPercent ?? ''}
                          onChange={(e) => setFormData({ ...formData, readinessPercent: e.target.value })}
                          className="w-full p-2 border border-gray-200 rounded text-gray-900 focus:outline-none focus:border-[#A38D6D] bg-white font-mono"
                        />
                      </div>
                    </div>

                    {/* Проверка Кадастра: «не проверяли» — отдельное состояние, а не отсутствие
                        галочки, чтобы объект по умолчанию не заявлял, что он свободен. */}
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1.5">Обременения и аресты (по данным Кадастра)</label>
                      <div className="flex flex-wrap gap-2">
                        {ENCUMBRANCE_STATES.map(({ value, label, tone }) => {
                          const active = formData.isFreeOfEncumbrances === value;
                          return (
                            <button
                              key={String(value)}
                              type="button"
                              onClick={() => setFormData({ ...formData, isFreeOfEncumbrances: value })}
                              className={`px-3 py-1.5 rounded-sm border text-[9px] uppercase font-bold tracking-wider cursor-pointer ${
                                active ? tone : 'border-gray-200 bg-white text-gray-400 hover:text-gray-600'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      {formData.encumbranceCheckedAtUtc && formData.isFreeOfEncumbrances != null && (
                        <p className="mt-1 text-[9px] font-mono text-gray-400">
                          Проверено: {new Date(formData.encumbranceCheckedAtUtc).toLocaleDateString('ru-RU')}
                        </p>
                      )}
                    </div>

                  </div>
                )}
                </div>
                <div data-tab="chain" className={formTab === 'chain' ? 'space-y-5' : 'hidden'}>
                {formMode === 'edit' && formData.id && formTab === 'chain' && <TokenContractPanel propertyId={formData.id} />}
                </div>
                <div data-tab="media" className={formTab === 'media' ? 'space-y-5' : 'hidden'}>
                {/* Images Upload Area */}
                {formMode !== 'addUnits' && formMode !== 'editBuilding' && (
                <div className="border-t border-gray-100 pt-4">
                  <span className="block text-sm font-semibold text-gray-900 mb-2">
                    {formMode === 'create' ? 'Фото здания' : 'Фото помещения'} (максимум {MAX_IMAGES})
                  </span>
                  
                  <div className="grid grid-cols-3 gap-3 mb-3">
                    {/* Render existing selected images */}
                    {formData.images && formData.images.map((img, idx) => (
                      <div key={idx} className="relative h-24 bg-gray-50 border border-gray-150 rounded-sm overflow-hidden group">
                        <img src={img} alt={`Preview ${idx}`} className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => {
                            const files = formData.imageFiles || [];
                            // `images` holds already-saved photos first, then previews of newly
                            // picked ones; `imageFiles` only holds the new files. Map the clicked
                            // image index into the file list so removing a saved photo doesn't
                            // drop an unrelated pending upload.
                            const firstNewIdx = formData.images.length - files.length;
                            const fileIdx = idx - firstNewIdx;
                            const updatedImages = formData.images.filter((_, i) => i !== idx);
                            const updatedFiles =
                              fileIdx >= 0 ? files.filter((_, i) => i !== fileIdx) : files;
                            setFormData({
                              ...formData,
                              images: updatedImages,
                              image: updatedImages[0] || '',
                              imageFiles: updatedFiles
                            });
                          }}
                          className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-[10px] uppercase font-bold tracking-wider transition-opacity cursor-pointer"
                        >
                          Удалить
                        </button>
                        <span className="absolute bottom-1 left-1 text-[8px] bg-[#111111]/80 text-white px-1.5 py-0.5 rounded font-mono">
                          #{idx + 1}
                        </span>
                      </div>
                    ))}
                    
                    {/* If under the limit, show an upload slot */}
                    {(!formData.images || formData.images.length < MAX_IMAGES) && (
                      <label className="border border-dashed border-gray-300 hover:border-[#A38D6D] h-24 rounded-sm flex flex-col items-center justify-center cursor-pointer transition-colors text-gray-400 hover:text-[#A38D6D] p-2 text-center bg-gray-50/50">
                        <Upload size={16} className="mb-1 text-gray-400" />
                        <span className="text-[8px] uppercase tracking-wider font-bold">Добавить</span>
                        <span className="text-[7px] text-gray-400 font-mono">Макс. {MAX_IMAGES}</span>
                        <input
                          type="file"
                          accept="image/*"
                          multiple={MAX_IMAGES - (formData.images ? formData.images.length : 0) > 1}
                          onChange={(e) => {
                            const files = Array.from(e.target.files || []);
                            const limit = MAX_IMAGES - (formData.images ? formData.images.length : 0);
                            const allowedFiles = files.slice(0, limit);
                            
                            allowedFiles.forEach(file => {
                              const reader = new FileReader();
                              reader.onloadend = () => {
                                setFormData(prev => {
                                  const updated = [...(prev.images || []), reader.result];
                                  return {
                                    ...prev,
                                    images: updated,
                                    image: updated[0] || '',
                                    // Keep the real File to upload after the property is created
                                    imageFiles: [...(prev.imageFiles || []), file]
                                  };
                                });
                              };
                              reader.readAsDataURL(file);
                            });
                          }}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>
                  
                  <label className="flex items-center gap-2 mb-2 text-[10px] text-gray-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={imagesAreRenders(formData)}
                      onChange={(e) => setFormData({ ...formData, imagesAreRenders: e.target.checked })}
                      className="accent-[#A38D6D]"
                    />
                    Это визуализации (рендеры), а не фото — на сайте будут с пометкой «Визуализация»
                  </label>

                  <p className="text-[8px] text-gray-400 font-mono">
                    Выберите JPG, PNG или WEBP (макс. {MAX_IMAGES}). При создании фото загружаются на сервер.
                  </p>
                </div>
                )}

                </div>
                <div data-tab="media" className={formTab === 'media' ? 'space-y-5' : 'hidden'}>
                {/* Documents attach area (available right at registration) — compact */}
                {/* Общий пакет документов — только при регистрации здания. В режиме
                    «добавить помещения» документы прикладываются к каждому помещению отдельно. */}
                {formMode !== 'addUnits' && (
                <div className="border-t border-gray-100 pt-4">
                  <span className="block text-sm font-semibold text-gray-900 mb-2">
                    Документы объекта
                  </span>
                  {/* При правке здания документы ложатся на выбранное помещение: бэкенд хранит их
                      на выпуске, не на здании. Нет помещений — уйдут к первому новому. */}
                  {formMode === 'editBuilding' && (
                    <div className="mb-2">
                      <label className="block text-xs font-medium text-gray-600 mb-1.5">
                        Прикрепить к помещению
                      </label>
                      {editBuildingUnits.length > 0 ? (
                        <select
                          value={formDocTargetId}
                          onChange={(e) => setFormDocTargetId(e.target.value)}
                          className="w-full p-2 border border-gray-200 rounded text-xs bg-white text-gray-900 focus:outline-none focus:border-[#A38D6D]"
                        >
                          {editBuildingUnits.map((u) => (
                            <option key={u.id} value={u.id}>{u.name}</option>
                          ))}
                        </select>
                      ) : (
                        <p className="text-xs text-gray-500">К первому новому помещению из списка выше.</p>
                      )}
                    </div>
                  )}
                  {formMode === 'create' && (
                    <p className="text-xs text-gray-500 mb-2">
                      Хранятся на выпуске, а не на здании, поэтому прикрепляются к первому помещению
                      из списка.
                    </p>
                  )}

                  {/* List of attached documents */}
                  {formDocs.length > 0 && (
                    <div className="space-y-1.5 mb-2.5">
                      {formDocs.map(doc => (
                        <div key={doc.id} className="flex justify-between items-center py-1.5 px-2 border border-gray-150 rounded bg-[#FBFBFA]">
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText size={13} className="text-[#A38D6D] shrink-0" />
                            <span className="font-bold text-gray-900 truncate text-[11px]">{doc.title}</span>
                            <span className="text-[8px] text-gray-400 font-mono uppercase tracking-wider shrink-0">{doc.category} • {doc.fileSize}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveFormDoc(doc.id)}
                            className="p-1 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors shrink-0"
                            title="Удалить документ"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Add document: name + category + upload, one compact row */}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      placeholder="Название документа (необязательно)"
                      value={formDocTitle}
                      onChange={(e) => setFormDocTitle(e.target.value)}
                      className="flex-1 p-2 border border-gray-200 rounded text-xs bg-white text-gray-900 focus:outline-none focus:border-[#A38D6D]"
                    />
                    <select
                      value={formDocCategory}
                      onChange={(e) => setFormDocCategory(e.target.value)}
                      className="p-2 border border-gray-200 rounded text-xs bg-white text-gray-900 focus:outline-none focus:border-[#A38D6D] sm:w-36 shrink-0"
                    >
                      {DOCUMENT_CATEGORIES.map(({ value, label }) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                    <label className="flex items-center justify-center gap-1.5 border border-dashed border-gray-300 hover:border-[#A38D6D] rounded px-3 py-2 cursor-pointer transition-colors text-gray-500 hover:text-[#A38D6D] bg-white shrink-0">
                      <Upload size={13} />
                      <span className="text-[9px] uppercase tracking-widest font-bold whitespace-nowrap">Загрузить файл</span>
                      <input
                        type="file"
                        multiple
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"
                        onChange={handleFormDocFiles}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
                )}

                </div>
                {saving && saveProgress && (
                  <div className="text-[10px] font-mono text-gray-600 bg-gray-50 border border-gray-200 rounded px-3 py-2">
                    {saveProgress}
                  </div>
                )}

                {saveError && (
                  <div className="text-[10px] font-mono text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
                    ⚠ {saveError}
                  </div>
                )}

                <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white flex gap-3 border-t border-gray-200 rounded-b-lg">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => { setShowFormModal(false); setUnitsTarget(null); }}
                    className="flex-1 bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 font-bold uppercase tracking-widest py-2.5 rounded transition-all text-center cursor-pointer disabled:opacity-50"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 bg-[#111111] hover:bg-[#A38D6D] text-white font-bold uppercase tracking-widest py-2.5 rounded transition-all text-center cursor-pointer disabled:opacity-60"
                  >
                    {saving
                      ? 'Сохранение…'
                      : formMode === 'create'
                        ? `Создать объект${formUnits.length ? ` и ${formUnits.length} помещ.` : ''}`
                        : formMode === 'addUnits'
                          ? `Добавить ${formUnits.length} помещ.`
                          : formMode === 'editBuilding'
                            ? `Сохранить здание${formUnits.length ? ` и добавить ${formUnits.length} помещ.` : ''}`
                            : 'Сохранить изменения'}
                  </button>
                </div>
              </form>
            </motion.div>
            </div>
          </div>
        )}
      </AnimatePresence>

      {/* Building card — the physical object itself: passport, totals over its units, unit list. */}
      <AnimatePresence>
        {selectedBuilding && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-end z-50 p-0 sm:p-4">
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 220 }}
              className="bg-white h-full sm:max-h-[96vh] w-full max-w-2xl sm:rounded-sm shadow-2xl flex flex-col overflow-hidden text-left border-l border-gray-200"
            >
              <div className="relative h-48 bg-gray-100 shrink-0">
                <img
                  src={selectedBuilding.images[buildingImgIndex] || selectedBuilding.image}
                  alt={selectedBuilding.name}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent pointer-events-none" />

                {selectedBuilding.images.length > 1 && (
                  <div className="absolute bottom-4 right-6 flex gap-1.5 z-10 bg-black/40 backdrop-blur-xs p-1.5 rounded-full">
                    {selectedBuilding.images.map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setBuildingImgIndex(idx)}
                        className={`w-2 h-2 rounded-full transition-all cursor-pointer ${
                          buildingImgIndex === idx ? 'bg-[#A38D6D] scale-125' : 'bg-white/60 hover:bg-white'
                        }`}
                        title={`Фото ${idx + 1}`}
                      />
                    ))}
                  </div>
                )}

                <button
                  onClick={() => setSelectedBuilding(null)}
                  className="absolute top-4 right-4 cursor-pointer bg-black/50 text-white hover:bg-black/80 w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold font-mono transition-colors"
                >
                  ✕
                </button>

                <div className="absolute bottom-4 left-6 text-white">
                  <span className="text-[8px] font-mono uppercase tracking-widest text-[#A38D6D] font-bold flex items-center gap-1 mb-1">
                    <Building size={10} />
                    Карточка здания
                  </span>
                  <h3 className="text-xl font-serif font-bold leading-tight">{selectedBuilding.name}</h3>
                  <p className="text-[10px] text-gray-300 font-mono mt-0.5 uppercase tracking-wide">
                    {[selectedBuilding.city, selectedBuilding.address].filter(Boolean).join(' • ') || 'Здание'}
                  </p>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-6 space-y-7">
                <div>
                  <h4 className="text-sm font-serif font-bold text-gray-900 mb-3">Паспорт здания</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      ['Тип', selectedBuilding.type || '—'],
                      ['Застройщик', selectedBuilding.developer || '—'],
                      ['Этажность', selectedBuilding.floors ? `${selectedBuilding.floors} эт.` : '—'],
                      ['Год сдачи', selectedBuilding.completionYear || '—'],
                    ].map(([label, value]) => (
                      <div key={label} className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                        <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">{label}</span>
                        <span className="text-sm font-bold text-gray-900 break-words">{value}</span>
                      </div>
                    ))}
                  </div>
                  {selectedBuilding.address && (
                    <p className="flex items-start gap-1.5 text-[11px] text-gray-600 mt-3">
                      <MapPin size={12} className="text-[#A38D6D] mt-0.5 shrink-0" />
                      {selectedBuilding.address}
                    </p>
                  )}
                  {selectedBuilding.description && (
                    <p className="text-sm text-gray-600 leading-relaxed mt-3">{selectedBuilding.description}</p>
                  )}
                </div>

                {/* Totals — the building issues nothing itself, so these are sums over its units. */}
                <div>
                  <h4 className="text-sm font-serif font-bold text-gray-900 mb-3">Итого по зданию</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      ['Помещений', selectedBuildingUnits.length.toLocaleString('ru-RU')],
                      ['Общая площадь', `${buildingTotals.area.toFixed(2)} м²`],
                      ['Всего токенов', buildingTotals.tokens.toLocaleString('ru-RU')],
                      ['Стоимость', formatMoney(buildingTotals.value, selectedBuildingUnits[0]?.currency || currency)],
                    ].map(([label, value]) => (
                      <div key={label} className="bg-[#FAF8F3]/60 border border-gray-100 rounded p-3">
                        <span className="text-[9px] uppercase text-gray-400 font-bold tracking-wider block mb-1">{label}</span>
                        <span className="text-sm font-bold font-mono text-gray-900">{value}</span>
                      </div>
                    ))}
                  </div>
                  {buildingTotals.tokens > 0 && (() => {
                    const sold = Math.max(0, Math.min(100, (buildingTotals.sold / buildingTotals.tokens) * 100));
                    return (
                      <div className="mt-4">
                        <div className="flex justify-between items-center text-[9px] font-mono mb-1">
                          <span className="uppercase tracking-wider text-gray-400 font-semibold">Продано долей по зданию</span>
                          <span className="font-bold text-gray-700">{sold.toFixed(2)}%</span>
                        </div>
                        <div className="w-full bg-gray-100 h-1.5 rounded overflow-hidden">
                          <div className="h-full bg-[#A38D6D]" style={{ width: `${sold}%` }} />
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div>
                  <div className="flex items-center justify-between gap-3 mb-3">
                    <h4 className="text-sm font-serif font-bold text-gray-900">
                      Помещения ({selectedBuildingUnits.length})
                    </h4>
                    <div className="flex items-center gap-2 shrink-0">
                    {selectedBuilding.isEditable && (
                      <button
                        type="button"
                        onClick={(e) => { const b = selectedBuilding; setSelectedBuilding(null); handleOpenEditBuilding(b, e); }}
                        className="flex items-center gap-1.5 border border-gray-200 text-gray-600 hover:text-[#A38D6D] hover:border-[#A38D6D] px-2.5 py-1.5 rounded text-[9px] uppercase font-bold tracking-wider cursor-pointer shrink-0"
                      >
                        <Edit3 size={11} />
                        <span>Изменить здание</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => { const b = selectedBuilding; setSelectedBuilding(null); handleOpenAddUnits(b, e); }}
                      className="flex items-center gap-1.5 border border-gray-200 text-gray-600 hover:text-[#A38D6D] hover:border-[#A38D6D] px-2.5 py-1.5 rounded text-[9px] uppercase font-bold tracking-wider cursor-pointer shrink-0"
                    >
                      <Plus size={11} />
                      <span>Добавить</span>
                    </button>
                    </div>
                  </div>
                  {selectedBuildingUnits.length === 0 ? (
                    <p className="text-[11px] text-gray-400 font-mono">В этом здании ещё нет помещений.</p>
                  ) : (
                    <div className="border border-gray-150 rounded-sm divide-y divide-gray-100">
                      {selectedBuildingUnits.map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => {
                            setSelectedBuilding(null);
                            setSelectedProp(u);
                            setActiveSubTab('info');
                            setActiveImgIndex(0);
                          }}
                          className="w-full flex items-center justify-between gap-3 px-3 py-2 hover:bg-[#FAF8F3]/60 transition-colors cursor-pointer text-left"
                        >
                          <span className="min-w-0">
                            <span className="block text-[12px] text-gray-900 truncate">{u.name}</span>
                            <span className="block text-[10px] font-mono text-gray-500 truncate">
                              {[
                                UNIT_TYPE_LABELS[u.unitType] || 'Помещение',
                                u.unitNumber ? `№${u.unitNumber}` : null,
                                isParkingUnitType(u.unitType) && formatParkingSpot(u) !== '—'
                                  ? formatParkingSpot(u)
                                  : null,
                                u.floorNumber != null ? `${u.floorNumber} эт.` : null,
                                u.totalAreaSqM ? `${Number(u.totalAreaSqM).toFixed(2)} м²` : null,
                              ].filter(Boolean).join(' • ')}
                            </span>
                          </span>
                          <span className="text-right shrink-0">
                            <span className="block text-[11px] font-mono font-bold text-gray-900">
                              {formatMoney(u.tokenPrice, u.currency)}
                            </span>
                            <span className="block text-[9px] font-mono text-gray-500">
                              {(u.availableTokens ?? 0).toLocaleString('ru-RU')} / {(u.totalTokens ?? 0).toLocaleString('ru-RU')}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="border-t border-gray-100 p-4 shrink-0">
                <button
                  onClick={() => setSelectedBuilding(null)}
                  className="w-full bg-[#111111] hover:bg-[#A38D6D] text-white text-[10px] font-bold uppercase tracking-widest py-3 rounded transition-all cursor-pointer"
                >
                  Закрыть карточку
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
