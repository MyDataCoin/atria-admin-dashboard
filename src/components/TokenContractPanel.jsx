import React, { useEffect, useState } from 'react';
import api from '../api';

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;

/**
 * Токен-контракт выпуска: что привязано сейчас и форма привязки.
 *
 * Своя кнопка, а не общий «Сохранить» формы: привязка идёт отдельным запросом, бэкенд сверяет
 * propertyId() контракта с этим выпуском и откажет (409), если контракт выпущен под другой объект.
 */
export default function TokenContractPanel({ propertyId }) {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState({ tokenContractAddress: '', tokenChain: 'bsc', issuerWalletAddress: '', deploymentBlock: '' });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const load = async () => {
    setLoadError('');
    try {
      const data = await api.properties.getTokenContract(propertyId);
      setInfo(data);
      setForm((f) => ({
        ...f,
        tokenContractAddress: data.tokenContractAddress || '',
        tokenChain: data.tokenChain || f.tokenChain,
        issuerWalletAddress: data.issuerWalletAddress || '',
      }));
    } catch (e) {
      setLoadError(e?.message || 'Не удалось загрузить привязку');
    }
  };

  useEffect(() => {
    if (propertyId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propertyId]);

  const valid =
    ADDRESS.test(form.tokenContractAddress.trim()) &&
    ADDRESS.test(form.issuerWalletAddress.trim()) &&
    form.tokenChain.trim() !== '' &&
    (form.deploymentBlock === '' || /^\d+$/.test(form.deploymentBlock));

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await api.properties.setTokenContract(propertyId, {
        tokenContractAddress: form.tokenContractAddress.trim(),
        tokenChain: form.tokenChain.trim(),
        issuerWalletAddress: form.issuerWalletAddress.trim(),
        deploymentBlock: form.deploymentBlock === '' ? null : Number(form.deploymentBlock),
      });
      setMessage({ ok: true, text: 'Контракт привязан.' });
      await load();
    } catch (e) {
      setMessage({ ok: false, text: e?.message || 'Не удалось привязать контракт' });
    } finally {
      setSaving(false);
    }
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const input = 'w-full px-3 py-2 border border-gray-200 rounded-lg font-mono text-xs focus:outline-none focus:ring-2 focus:ring-gray-900/10';

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-1.5">
        <div className="text-xs text-gray-500">Сейчас привязан</div>
        {loadError ? (
          <div className="text-sm text-red-600">{loadError}</div>
        ) : !info ? (
          <div className="text-sm text-gray-400">Загружаем…</div>
        ) : info.tokenContractAddress ? (
          <div className="text-sm">
            <span className="font-mono break-all">{info.tokenContractAddress}</span>
            <span className="text-gray-500"> · {info.tokenChain}{info.chainId ? ` (chain ${info.chainId})` : ''}</span>
            {info.explorerUrl && (
              <a href={info.explorerUrl} target="_blank" rel="noreferrer" className="ml-2 underline text-gray-700">в обозревателе</a>
            )}
          </div>
        ) : (
          <div className="text-sm text-gray-500">Контракт не привязан</div>
        )}
        {info?.propertyIdBytes32 && (
          <div className="text-xs text-gray-500">
            PROPERTY_ID для деплоя: <span className="font-mono break-all text-gray-700">{info.propertyIdBytes32}</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3">
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1.5">Адрес контракта токена</label>
          <input className={input} value={form.tokenContractAddress} onChange={set('tokenContractAddress')} placeholder="0x…" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1.5">Сеть (тег из настроек бэкенда)</label>
            <input className={input} value={form.tokenChain} onChange={set('tokenChain')} placeholder="bsc" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1.5">Блок развёртывания</label>
            <input className={input} value={form.deploymentBlock} onChange={set('deploymentBlock')} inputMode="numeric" placeholder="необязательно" />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1.5">Кошелёк эмитента</label>
          <input className={input} value={form.issuerWalletAddress} onChange={set('issuerWalletAddress')} placeholder="0x…" />
        </div>
      </div>

      {message && (
        <div className={`text-sm ${message.ok ? 'text-green-700' : 'text-red-600'}`}>{message.text}</div>
      )}

      <button
        type="button"
        onClick={save}
        disabled={!valid || saving}
        className="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm disabled:opacity-40"
      >
        {saving ? 'Привязываем…' : 'Привязать контракт'}
      </button>
    </div>
  );
}
