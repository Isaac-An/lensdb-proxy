'use client';

import React, { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Upload } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useFirebase } from '@/firebase';
import { getIdToken } from 'firebase/auth';
import { Progress } from '@/components/ui/progress';

const BUCKET = 'studio-3861763439-b3374.firebasestorage.app';

/** What a datasheet can arrive as. Kept in step with fileKind() in the function. */
const ACCEPTED = /\.(pdf|jpe?g|png|webp|heic|xlsx|xls|csv)$/i;

const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg',
  png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
};

/*
 * Which folder the file lands in decides which database it joins.
 *
 * The storage trigger routes on the folder: lens-pdfs/ goes to the Appleye
 * database, supplier-datasheets/ to the supplier one. Passing it here keeps
 * one uploader for both rather than two that drift apart.
 */
type PdfUploaderProps = {
  folder?: 'lens-pdfs' | 'supplier-datasheets';
  label?: string;
};

export function PdfUploader({ folder = 'lens-pdfs', label = 'Upload PDF' }: PdfUploaderProps = {}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const { auth } = useFirebase();
  const { toast } = useToast();

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length || !auth) return;

    /*
     * Suppliers send what they have: a PDF, a photo of a printed sheet, or a
     * spreadsheet. A spreadsheet is stored and queued for review rather than
     * read automatically, because its figures are in cells and deserve the
     * spreadsheet reader rather than a model's reading of a picture of them.
     */
    const pdfs = files.filter(f => ACCEPTED.test(f.name));
    if (!pdfs.length) {
      toast({
        variant: 'destructive',
        title: 'Cannot read that file',
        description: 'Datasheets can be PDF, a photo (jpg, png, webp, heic) or a spreadsheet (xlsx, xls, csv).',
      });
      return;
    }

    setIsUploading(true);
    setProgress(0);

    try {
      const token = await getIdToken(auth.currentUser!);
      let completed = 0;
      let skipped = 0;

      for (const file of pdfs) {
        /*
         * Has this exact file been uploaded before?
         *
         * Uploading the same name again replaces the stored file without a
         * word, and the replacement might be a different revision of the
         * drawing. Worth a question: the person uploading usually knows
         * whether they meant to.
         */
        const already = await fetch(
          `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/`
          + `${encodeURIComponent(`${folder}/${file.name}`)}`,
          { headers: { Authorization: `Firebase ${token}` } },
        ).then(r => r.ok).catch(() => false);

        if (already) {
          const replace = window.confirm(
            `${file.name} has already been uploaded.\n\n`
            + 'Uploading it again replaces the stored file and re-reads it. '
            + 'Any figures you have corrected by hand on that lens stay as they are.\n\n'
            + 'Upload it again?',
          );
          if (!replace) {
            skipped += 1;
            completed += 1;
            setProgress(Math.round((completed / pdfs.length) * 100));
            continue;
          }
        }

        const encodedPath = encodeURIComponent(`${folder}/${file.name}`);
        const url = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o?name=${encodedPath}&uploadType=media`;

        const response = await fetch(url, {
          method: 'POST',
          headers: {
            // The stored content type has to match the file, or the storage
            // rules reject it and the function cannot tell what it is.
            'Content-Type': CONTENT_TYPES[(file.name.split('.').pop() ?? '').toLowerCase()]
              ?? 'application/octet-stream',
            'Authorization': `Firebase ${token}`,
          },
          body: file,
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err?.error?.message || 'Upload failed');
        }

        completed++;
        setProgress(Math.round((completed / pdfs.length) * 100));
      }

      if (skipped === pdfs.length) {
        toast({ title: 'Nothing uploaded', description: 'Every file was already there.' });
        return;
      }

      toast({
        title: 'Upload complete',
        description: (skipped ? `${skipped} already there, skipped. ` : '')
          + (folder === 'supplier-datasheets'
          ? `${pdfs.length - skipped} datasheet(s) uploaded. Extraction is running; each lens will appear for review before it joins the searchable set.`
          : `${pdfs.length - skipped} file(s) uploaded. AI extraction is running, lenses will appear shortly.`),
      });
    } catch (err: any) {
      toast({ variant: 'destructive', title: 'Upload failed', description: err.message });
    } finally {
      setIsUploading(false);
      setProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <>
      <Button size="sm" onClick={() => fileInputRef.current?.click()} disabled={isUploading}>
        <Upload className="mr-2 h-4 w-4" />
        {isUploading ? `Uploading... ${progress}%` : label}
      </Button>
      {isUploading && <Progress value={progress} className="w-32" />}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        className="hidden"
        accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.xls,.csv"
        multiple
      />
    </>
  );
}
