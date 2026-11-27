import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, Check, X, Undo2, Loader2, RefreshCw, AlertTriangle } from 'lucide-react';
import api from '../api';
import { formatVal, plural } from '../utils';

const KIND_LABEL = {
  PayoutRun: 'Выплата держателям',
  InvestorBlock: 'Блокировка инвестора',
};

const PAYOUT_KIND_LABEL = { Dividend: 'Доход', CapitalReturn: 'Возврат капитала' };
const METHOD_LABEL = { BankTransfer: 'банковским переводом', Wallet: 'на кошелёк' };

function formatDateTime(iso) {
  if (!iso) return '—';
  const raw = /([Zz]|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
  return new Date(raw).toLocaleString('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Запросы, которые нельзя выполнить в одиночку: выплата держателям, блокировка инвестора.
 *
 * Один человек запрашивает, другой подтверждает — бэкенд отклонит подтверждение от автора запроса,
 * поэтому на своём запросе вместо «Подтвердить» стоит «Отозвать». Для выплаты карточка показывает
 * саму ведомость (сумма, вид, сколько держателей): подтверждать вслепую — это не второе
 * подтверждение, а вторая подпись под тем, чего не видел.
 */
export default function CriticalApprovals({ currentUserId, kinds, onDecided, emptyHidden = false }) {
  const [actions, setActions] = useState([]);
  const [details, setDetails] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);

  // Строка, а не массив: новый массив на каждый рендер перезапускал бы загрузку бесконечно.
  const kindsKey = kinds ? kinds.join(',') : '';

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const all = (await api.governance.pending()) ?? [];
      const wanted = kindsKey ? kindsKey.split(',') : null;
      const visible = wanted ? all.filter((a) => wanted.includes(a.kind)) : all;
      setActions(visible);

      const runs = await Promise.all(
        visible
          .filter((a) => a.kind === 'PayoutRun')
          .map(async (a) => {
            try {
              const detail = await api.payouts.get(a.targetId);
              let propertyName = null;
              try {
                propertyName = (await api.properties.get(detail.run.propertyId))?.name ?? null;
              } catch {
                /* название объекта — не обязательная часть карточки */
              }
              return [a.targetId, { run: detail.run, propertyName }];
            } catch {
              return [a.targetId, null];
            }
          }),
      );
      setDetails(Object.fromEntries(runs));
    } catch {
      setActions([]);
      setError('Не удалось загрузить запросы на подтверждение.');
    } finally {
      setLoading(false);
    }
  }, [kindsKey]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (action, kind) => {
    let note = null;
    if (kind === 'reject') {
      note = window.prompt('Почему отклоняете? Причину увидит автор запроса.');
      if (!note?.trim()) return;
    }
    setBusy(`${action.id}:${kind}`);
    setError('');
    try {
      if (kind === 'approve') await api.governance.approve(action.id);
      else if (kind === 'reject') await api.governance.reject(action.id, note.trim());
      else await api.governance.withdraw(action.id);
      await load();
      onDecided?.(action, kind);
    } catch (e) {
      setError(e?.problem?.detail ?? e?.message ?? 'Не удалось выполнить действие.');
    } finally {
      setBusy(null);
    }
  };

  if (emptyHidden && !loading && !error && actions.length === 0) return null;

  return (
    <div className="bg-white border border-gray-100 rounded-sm p-6 shadow-xs space-y-4">
      <div className="flex items-center justify-between gap-3 border-b border-gray-150 pb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck size={15} className="text-[#A38D6D]" />
          <h3 className="text-base font-serif font-bold text-gray-900">Ожидают второго подтверждения</h3>
          {actions.length > 0 && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
              {actions.length}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="rounded p-1.5 text-gray-400 hover:text-gray-700 disabled:opacity-50 cursor-pointer"
          title="Обновить"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          <AlertTriangle size={13} />
          <span>{error}</span>
        </div>
      )}

      {loading && actions.length === 0 ? (
        <div className="py-4 flex items-center gap-2 text-gray-400 text-xs">
          <Loader2 size={12} className="animate-spin" /> Загрузка…
        </div>
      ) : actions.length === 0 ? (
        <p className="text-[11px] text-gray-400 font-serif">Запросов на подтверждение нет.</p>
      ) : (
        <ul className="space-y-3">
          {actions.map((a) => {
            const mine = currentUserId && a.requestedByUserId === currentUserId;
            const payout = a.kind === 'PayoutRun' ? details[a.targetId] : null;
            const run = payout?.run;
            return (
              <li key={a.id} className="rounded-lg border border-gray-100 p-4 text-xs space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="font-bold text-gray-900">{KIND_LABEL[a.kind] ?? a.kind}</div>
                    {run ? (
                      <div className="text-gray-700">
                        <span className="font-mono font-bold">{formatVal(run.declaredAmount, run.currency, true)}</span>
                        {' · '}
                        {PAYOUT_KIND_LABEL[run.kind] ?? run.kind}
                        {' · '}
                        {run.holderCount} {plural(run.holderCount, 'держатель', 'держателя', 'держателей')}
                        {' · '}
                        {METHOD_LABEL[run.method] ?? run.method}
                        {payout.propertyName && <span className="text-gray-500"> · «{payout.propertyName}»</span>}
                      </div>
                    ) : a.kind === 'PayoutRun' ? (
                      <div className="text-rose-600">Не удалось загрузить ведомость — не подтверждайте вслепую.</div>
                    ) : null}
                    {(run?.note || a.reason) && (
                      <div className="text-gray-500">Назначение: {run?.note || a.reason}</div>
                    )}
                    <div className="text-[10px] text-gray-400">
                      Запрошено {formatDateTime(a.requestedAtUtc)}
                      {mine ? ' · вами' : ''} · действует до {formatDateTime(a.expiresAtUtc)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {mine ? (
                      <>
                        <span className="text-[10px] text-gray-400 max-w-[180px] text-right">
                          Подтвердить должен другой администратор
                        </span>
                        <button
                          type="button"
                          onClick={() => act(a, 'withdraw')}
                          disabled={!!busy}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-600 hover:border-gray-400 disabled:opacity-50 cursor-pointer"
                        >
                          {busy === `${a.id}:withdraw` ? <Loader2 size={11} className="animate-spin" /> : <Undo2 size={11} />}
                          Отозвать
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => act(a, 'approve')}
                          disabled={!!busy || (a.kind === 'PayoutRun' && !run)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                        >
                          {busy === `${a.id}:approve` ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                          Подтвердить
                        </button>
                        <button
                          type="button"
                          onClick={() => act(a, 'reject')}
                          disabled={!!busy}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-600 hover:border-rose-300 hover:text-rose-600 disabled:opacity-50 cursor-pointer"
                        >
                          {busy === `${a.id}:reject` ? <Loader2 size={11} className="animate-spin" /> : <X size={11} />}
                          Отклонить
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
