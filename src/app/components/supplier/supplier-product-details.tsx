'use client';
import React, { useState, useMemo, useEffect } from 'react';
import type { SupplierLens, Lens } from '@/app/lib/types';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Calculator, X, StickyNote, Pencil, Trash2, Check, FileText, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFirebase } from '@/firebase';
import { collection, getDocs, addDoc, serverTimestamp } from 'firebase/firestore';
import { LensComparison } from '../lens-comparison';
import { FovCalculator } from '../fov-calculator';

type ProductDetailsProps = {
  lens: SupplierLens | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const TEXT = 'rgba(76,76,76,1)';
const TEXT_MUTED = 'rgba(28,28,28,1)';

const glassStyle = {
  background: 'rgba(255, 255, 255, 1)',
  backdropFilter: 'blur(20px) saturate(200%)',
  WebkitBackdropFilter: 'blur(200px) saturate(200%)',
  border: '1px solid rgba(255,255,255,0.85)',
  boxShadow: '0 2px 32px rgba(0,0,0,0.10), 0 1px 0 rgba(255,255,255,1) inset',
} as const;

const backdropStyle = {
  background: 'rgba(100, 100, 100, 0.55)',
  backdropFilter: 'blur(16px)',
  WebkitBackdropFilter: 'blur(16px)',
} as const;

const inputStyle = { background: 'white', border: '1px solid #d1d5db', color: TEXT };
const divider = <div style={{ height: '1px', background: 'rgb(134, 134, 134)', margin: '4px 0' }} />;


const formatValue = (value: string | number | undefined | null, unit: string = '') => {
  if (value === null || value === undefined || String(value).trim() === '') return '—';
  return `${value}${unit}`;
};

type Note = { id: string; text: string; timestamp: number };

export function SupplierProductDetails({ lens, open, onOpenChange }: ProductDetailsProps) {
  const [showFov, setShowFov] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showSimilar, setShowSimilar] = useState(false);
  const [compareWith, setCompareWith] = useState<Lens | null>(null);
  const [similarBy, setSimilarBy] = useState<'sensor'|'efl'|'fov'|'imageCircle'>('sensor');
  const [allLensesPool, setAllLensesPool] = useState<Lens[]>([]);
  const [isLoadingPool, setIsLoadingPool] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [noteInput, setNoteInput] = useState('');
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const { firestore } = useFirebase();

  useEffect(() => {
    setShowSimilar(false);
    setShowNotes(false);
    setNotes([]);
    setNoteInput('');
  }, [lens]);

  useEffect(() => {
    if (!showSimilar || allLensesPool.length > 0 || !firestore) return;
    setIsLoadingPool(true);
    Promise.all([
      getDocs(collection(firestore, 'products')),
      getDocs(collection(firestore, 'supplier_lenses')),
    ]).then(([prodSnap, supSnap]) => {
      const all: Lens[] = [
        ...prodSnap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Lens)),
        ...supSnap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Lens)),
      ];
      setAllLensesPool(all);
    }).finally(() => setIsLoadingPool(false));
  }, [showSimilar, firestore]);

  useEffect(() => {
  if (!firestore || !lens?.id) return;
  setIsLoadingNotes(true);
  getDocs(collection(firestore, 'supplier_lenses', lens.id, 'notes'))
    .then(snap => {
      const loaded = snap.docs.map(d => ({ id: d.id, ...d.data() } as Note));
      loaded.sort((a, b) => b.timestamp - a.timestamp);
      setNotes(loaded);
    })
    .finally(() => setIsLoadingNotes(false));
}, [lens?.id, firestore]);

  const handleAddNote = async () => {
    if (!noteInput.trim() || !firestore || !lens?.id) return;
    setIsSavingNote(true);
    try {
      const ref = await addDoc(
        collection(firestore, 'supplier_lenses', lens.id, 'notes'),
        { text: noteInput.trim(), timestamp: Date.now(), createdAt: serverTimestamp() }
      );
      setNotes(prev => [{ id: ref.id, text: noteInput.trim(), timestamp: Date.now() }, ...prev]);
      setNoteInput('');
    } finally {
      setIsSavingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!firestore || !lens?.id) return;
    const { doc: fsDoc, deleteDoc: fsDeleteDoc } = await import('firebase/firestore');
    await fsDeleteDoc(fsDoc(firestore, 'supplier_lenses', lens.id, 'notes', noteId));
    setNotes(prev => prev.filter(n => n.id !== noteId));
  };

  const handleSaveEdit = async (noteId: string) => {
    if (!editingNoteText.trim() || !firestore || !lens?.id) return;
    const { doc: fsDoc, updateDoc } = await import('firebase/firestore');
    await updateDoc(fsDoc(firestore, 'supplier_lenses', lens.id, 'notes', noteId), { text: editingNoteText.trim() });
    setNotes(prev => prev.map(n => n.id === noteId ? { ...n, text: editingNoteText.trim() } : n));
    setEditingNoteId(null);
    setEditingNoteText('');
  };

  const similarLenses = useMemo(() => {
    if (!lens || allLensesPool.length === 0) return [];
    const pool = allLensesPool.filter(l => l.id !== lens.id);
    if (similarBy === 'sensor') {
      if (!lens.sensorSize) return [];
      return pool.filter(l => l.sensorSize === lens.sensorSize).slice(0, 5);
    }
    if (similarBy === 'efl') {
      const efl = parseFloat(lens.efl || '');
      if (isNaN(efl)) return [];
      return pool.filter(l => { const v = parseFloat(l.efl || ''); return !isNaN(v) && Math.abs(v - efl) / efl <= 0.2; })
        .sort((a,b) => Math.abs(parseFloat(a.efl||'0')-parseFloat(lens.efl||'0')) - Math.abs(parseFloat(b.efl||'0')-parseFloat(lens.efl||'0'))).slice(0, 5);
    }
    if (similarBy === 'fov') {
      const fov = parseFloat(lens.fovD || '');
      if (isNaN(fov)) return [];
      return pool.filter(l => { const v = parseFloat(l.fovD || ''); return !isNaN(v) && Math.abs(v - fov) <= 15; })
        .sort((a,b) => Math.abs(parseFloat(a.fovD||'0')-fov) - Math.abs(parseFloat(b.fovD||'0')-fov)).slice(0, 5);
    }
    if (similarBy === 'imageCircle') {
      const ic = parseFloat(lens.maxImageCircle || '');
      if (isNaN(ic)) return [];
      return pool.filter(l => { const v = parseFloat(l.maxImageCircle || ''); return !isNaN(v) && Math.abs(v - ic) <= 1; })
        .sort((a,b) => Math.abs(parseFloat(a.maxImageCircle||'0')-ic) - Math.abs(parseFloat(b.maxImageCircle||'0')-ic)).slice(0, 5);
    }
    return [];
  }, [lens, allLensesPool, similarBy]);

  if (!lens || !open) return null;

  const sidePanelOpen = showFov || showNotes;
  const btnBase = { background: 'rgba(255,255,255,0.4)', border: '1px solid rgba(134,134,134,0.4)', color: TEXT };
  const btnActive = { background: 'rgba(59,130,246,0.15)', border: '1px solid rgba(59,130,246,0.5)', color: 'rgba(59,130,246,1)' };

  return (
    <>
      <div className="fixed inset-0 z-50" style={backdropStyle} onClick={() => onOpenChange(false)} />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
        <div
          className="pointer-events-auto relative w-full max-h-[90vh] rounded-3xl overflow-hidden flex transition-all duration-300"
          style={{ ...glassStyle, maxWidth: sidePanelOpen ? '56rem' : '42rem' }}
        >
          {/* FOV Calculator panel */}
          {showFov && (
            <div className="w-64 shrink-0 overflow-y-auto p-6" style={{ borderRight: '1px solid #e5e7eb', background: 'rgba(249,250,251,0.8)' }}>
              <p className="text-sm font-semibold mb-4" style={{ color: TEXT }}>FOV Calculator</p>
              <FovCalculator lens={lens} />
            </div>
          )}

          {/* Notes panel */}
          {showNotes && (
            <div className="w-64 shrink-0 overflow-y-auto p-6 flex flex-col gap-3" style={{ borderRight: '1px solid #e5e7eb', background: 'rgba(249,250,251,0.8)' }}>
              <p className="text-sm font-semibold" style={{ color: TEXT }}>Notes</p>
              <div className="flex flex-col gap-2">
                <textarea
                  placeholder="Add a note..."
                  value={noteInput}
                  onChange={e => setNoteInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), handleAddNote())}
                  rows={3}
                  className="w-full rounded-md text-xs p-2 resize-none focus:outline-none focus:ring-1 focus:ring-blue-300"
                  style={inputStyle}
                />
                <Button size="sm" onClick={handleAddNote} disabled={isSavingNote || !noteInput.trim()} className="self-end" style={btnBase}>
                  {isSavingNote ? '...' : 'Add note'}
                </Button>
              </div>
              {isLoadingNotes ? (
                <p className="text-xs" style={{ color: TEXT_MUTED }}>Loading...</p>
              ) : notes.length === 0 ? (
                <p className="text-xs" style={{ color: TEXT_MUTED }}>No notes yet.</p>
              ) : (
                <div className="space-y-2">
                  {notes.map(n => (
                    <div key={n.id} className="group rounded-lg p-2" style={{ background: 'white', border: '1px solid #e5e7eb' }}>
                      {editingNoteId === n.id ? (
                        <div className="flex flex-col gap-1">
                          <textarea value={editingNoteText} onChange={e => setEditingNoteText(e.target.value)} rows={3}
                            className="w-full rounded text-xs p-1 resize-none focus:outline-none focus:ring-1 focus:ring-blue-300" style={inputStyle} autoFocus />
                          <div className="flex gap-1 justify-end">
                            <button onClick={() => { setEditingNoteId(null); setEditingNoteText(''); }} className="p-1 rounded hover:bg-gray-100">
                              <X className="h-3 w-3" style={{ color: 'rgba(134,134,134,1)' }} />
                            </button>
                            <button onClick={() => handleSaveEdit(n.id)} className="p-1 rounded hover:bg-gray-100">
                              <Check className="h-3 w-3" style={{ color: 'rgb(30,120,30)' }} />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-1">
                            <p className="text-xs flex-1" style={{ color: TEXT }}>{n.text}</p>
                            <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                              <button onClick={() => { setEditingNoteId(n.id); setEditingNoteText(n.text); }} className="p-0.5 rounded hover:bg-gray-100">
                                <Pencil className="h-3 w-3" style={{ color: 'rgba(134,134,134,1)' }} />
                              </button>
                              <button onClick={() => handleDeleteNote(n.id)} className="p-0.5 rounded hover:bg-red-50">
                                <Trash2 className="h-3 w-3" style={{ color: 'rgba(200,50,50,0.8)' }} />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs mt-1" style={{ color: 'rgba(134,134,134,1)' }}>{new Date(n.timestamp).toLocaleString()}</p>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Main specs panel */}
          <div className="flex-1 overflow-y-auto p-6 min-w-0">
            {/* Name on its own line, then buttons */}
            <div className="mb-4">
              <div className="flex items-start justify-between gap-2 mb-2">
                <h2 className="text-xl font-semibold" style={{ color: TEXT }}>{lens.name}</h2>
                <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} style={{ color: TEXT_MUTED }} className="shrink-0 -mt-1">
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button size="sm" onClick={() => { setShowFov(v => !v); setShowNotes(false); }} style={showFov ? btnActive : btnBase}>
                  <Calculator className="h-3 w-3 mr-1" />FOV
                </Button>
                <Button size="sm" onClick={() => { setShowNotes(v => !v); setShowFov(false); }} style={showNotes ? btnActive : btnBase}>
                  <StickyNote className="h-3 w-3 mr-1" />Notes
                  {notes.length > 0 && (
                    <span className="ml-1 rounded-full px-1 text-xs" style={{ background: 'rgba(59,130,246,0.2)', color: 'rgba(59,130,246,1)' }}>{notes.length}</span>
                  )}
                </Button>
                {lens.supplier && <Badge style={{ background: 'rgba(255,255,255,0.49)', color: TEXT, border: '1px solid rgba(255,255,255,0.25)' }}>{lens.supplier}</Badge>}
                {lens.countryOfOrigin && <Badge style={{ background: 'rgba(255,255,255,0.1)', color: TEXT, border: '1px solid rgba(255,255,255,0.2)' }}>{lens.countryOfOrigin}</Badge>}
              </div>
            </div>

            {divider}

            <div className="space-y-3 mt-3">
              <DetailItem label="Sensor Size" value={lens.sensorSize} />
              {divider}
              <DetailItem label="EFL" value={formatValue(lens.efl, ' mm')} />
              <DetailItem label="Max image circle" value={formatValue(lens.maxImageCircle, ' mm')} />
              <DetailItem label="F. No." value={formatValue(lens.fNo)} />
              <DetailItem label="Diagonal FOV" value={formatValue(lens.fovD, '°')} />
              <DetailItem label="Horizontal FOV" value={formatValue(lens.fovH, '°')} />
              <DetailItem label="Vertical FOV" value={formatValue(lens.fovV, '°')} />
              {divider}
              <DetailItem label="TTL" value={formatValue(lens.ttl, ' mm')} />
              <DetailItem label="Distortion" value={formatValue(lens.tvDistortion, '%')} />
              <DetailItem label="Relative illumination" value={formatValue(lens.relativeIllumination, '%')} />
              <DetailItem label="Chief ray angle" value={formatValue(lens.chiefRayAngle, '°')} />
              {divider}
              <DetailItem label="Mount type" value={lens.mountType} />
              <DetailItem label="Lens structure" value={lens.lensStructure} />
              {lens.price && <>{divider}<DetailItem label="Price" value={lens.price} /></>}
            </div>

            {divider}

            {/*
              The original file this lens was read from.

              A figure with no sheet behind it cannot be checked, and a lens
              read months ago is exactly when someone wants to see the
              original. The Appleye side has had this; the supplier side had
              no way to show a datasheet at all.
            */}
            <div className="flex justify-between items-center my-3">
              <p className="text-sm" style={{ color: TEXT_MUTED }}>Datasheet</p>
              {lens.pdfUrl && lens.pdfUrl.startsWith('https://') ? (
                <Button asChild size="sm">
                  <a href={lens.pdfUrl} target="_blank" rel="noopener noreferrer">
                    <FileText className="mr-2 h-4 w-4" />View
                  </a>
                </Button>
              ) : (
                <p className="text-sm" style={{ color: TEXT_MUTED }}>Not available</p>
              )}
            </div>

            {/*
              A datasheet that covers more than one sensor is not one lens.
              SYT6041E quotes a field of view for 1/2.5" and again for 1/3",
              so the extractor correctly returns two and stages them rather
              than inventing a single lens from both. Without this the card
              showed a name and fourteen empty rows, which reads as a failed
              extraction when nothing failed.
            */}
            {lens.extractionStatus === 'needs_split_review' && (
              <div className="rounded-md p-3 text-xs my-3 space-y-2"
                   style={{ background: 'rgba(99,60,180,0.08)', border: '1px solid rgba(99,60,180,0.30)', color: 'rgb(80,45,150)' }}>
                <p className="font-semibold">
                  This datasheet covers {lens.stagedLenses?.length ?? 'several'} sensor sizes, so it is more than one lens.
                </p>
                <p>
                  The figures differ per sensor and have not been written to a single row, because
                  merging them would produce a lens that does not exist. Each variant was read and
                  is listed below.
                </p>
                {!!lens.stagedLenses?.length && (
                  <ul className="space-y-1 pt-1">
                    {lens.stagedLenses.map((v: Record<string, unknown>, i: number) => (
                      <li key={i} style={{ listStyle: 'none' }}>
                        <span className="font-semibold">{String(v.sensorSize ?? `variant ${i + 1}`)}</span>
                        {' '}&mdash; EFL {String(v.efl ?? '?')} mm, F{String(v.fNo ?? '?')},
                        {' '}FOV D/H/V {String(v.fovD ?? '?')}/{String(v.fovH ?? '?')}/{String(v.fovV ?? '?')}&deg;
                      </li>
                    ))}
                  </ul>
                )}
                <p>
                  Splitting these into separate lenses is only wired up on My Database at the
                  moment, not here. The datasheet is saved and attached either way.
                </p>
              </div>
            )}
            {lens.extractionStatus === 'needs_review' && (
              <div className="flex items-start gap-2 rounded-md p-3 text-xs my-3"
                   style={{ background: 'rgba(230,160,30,0.10)', border: '1px solid rgba(230,160,30,0.30)', color: 'rgb(150,100,10)' }}>
                <AlertTriangle className="h-4 w-4 shrink-0 mt-px" />
                <div className="space-y-1">
                  <p>
                    {lens.readFromImage
                      ? 'This drawing had no text in it, so the figures were read off the page itself. Nothing here has been checked against a second source.'
                      : 'Read from a datasheet and not checked yet. Figures below have not been confirmed against the original.'}
                  </p>
                  {/*
                    Naming the fields matters. "Needs review" on its own makes
                    someone re-check thirteen figures to find the two that
                    were actually uncertain, so nobody checks any of them.
                  */}
                  {!!lens.uncertainFields?.length && (
                    <p>
                      <strong>Check these against the datasheet:</strong>{' '}
                      {lens.uncertainFields.join(', ')}
                    </p>
                  )}
                </div>
              </div>
            )}

            <div style={{ height: '1px', background: 'rgba(134,134,134,0.25)', margin: '12px 0' }} />

            <div>
              <button className="flex items-center justify-between w-full text-left py-2" onClick={() => setShowSimilar(v => !v)}>
                <p className="text-sm font-medium" style={{ color: TEXT }}>Similar lenses</p>
                <span className="text-xs" style={{ color: 'rgba(76,76,76,0.5)' }}>{showSimilar ? '▲' : '▼'}</span>
              </button>
              {showSimilar && (
                <div className="mt-2 space-y-2">
                  <div className="flex gap-1 flex-wrap">
                    {(['sensor','efl','fov','imageCircle'] as const).map(opt => (
                      <button key={opt} onClick={() => setSimilarBy(opt)} className="px-2 py-0.5 rounded-full text-xs border transition-colors"
                        style={similarBy === opt
                          ? { background: 'rgba(76,76,76,0.15)', border: '1px solid rgba(76,76,76,0.4)', color: TEXT }
                          : { background: 'transparent', border: '1px solid rgba(134,134,134,0.3)', color: 'rgba(76,76,76,0.5)' }
                        }>
                        {opt === 'sensor' ? 'Sensor' : opt === 'efl' ? 'EFL ±20%' : opt === 'fov' ? 'FOV ±15°' : 'Image Circle ±1mm'}
                      </button>
                    ))}
                  </div>
                  {isLoadingPool ? (
                    <p className="text-xs" style={{ color: 'rgba(76,76,76,0.5)' }}>Loading...</p>
                  ) : similarLenses.length === 0 ? (
                    <p className="text-xs" style={{ color: 'rgba(76,76,76,0.5)' }}>No similar lenses found.</p>
                  ) : (
                    <div className="space-y-1">
                      {similarLenses.map(sl => (
                        <button key={sl.id} onClick={() => setCompareWith(sl)}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-left transition-colors hover:bg-black/5"
                          style={{ border: '1px solid rgba(134,134,134,0.2)' }}>
                          <span className="text-xs font-medium line-clamp-1" style={{ color: TEXT }}>{sl.name}</span>
                          <span className="text-xs ml-2 shrink-0" style={{ color: 'rgba(76,76,76,0.5)' }}>
                            {similarBy === 'sensor' ? sl.sensorSize
                              : similarBy === 'efl' ? (sl.efl ? sl.efl + 'mm' : '—')
                              : similarBy === 'fov' ? (sl.fovD ? sl.fovD + '°' : '—')
                              : (sl.maxImageCircle ? sl.maxImageCircle + 'mm' : '—')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {compareWith && lens && (
        <LensComparison lenses={[lens, compareWith]} open={true} onOpenChange={(o) => { if (!o) setCompareWith(null); }} />
      )}
    </>
  );
}

const DetailItem = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="flex justify-between items-center">
    <p className="text-sm" style={{ color: 'rgba(76, 76, 76,1)' }}>{label}</p>
    <p className="text-sm font-medium" style={{ color: 'rgb(76, 76, 76)' }}>{formatValue(value as string)}</p>
  </div>
);