'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { createClient } from '@/lib/supabase/client';
import { friendlyDbError } from '@/lib/db-errors';
import { CURRENCY_LIST, FALLBACK_TIMEZONES, INDUSTRY_SUGGESTIONS } from '@/lib/currencies';
import { LOGO_BUCKET } from '@/lib/logo';
import type { Project } from '@/lib/project';
import { projectSchema } from '@/lib/schemas';
import { Avatar } from '@/components/shell';
import { Button } from '@/components/ui/button';
import { Field, Input, Notice } from '@/components/ui/input';
import { useToast } from '@/components/toast';

type V = z.infer<typeof projectSchema>;
const sel = 'h-10 w-full rounded-md border border-champagne bg-cream px-3 text-sm';
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MAX_LOGO = 1_048_576;

interface Props { mode: 'create' | 'edit'; userId: string; defaultCurrency?: string; project?: Project; logoUrl?: string | null; onSaved?: () => void }
export function ProjectForm({ mode, userId, defaultCurrency = 'PKR', project, logoUrl = null, onSaved }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const zones = useMemo(() => { try { const z = Intl.supportedValuesOf('timeZone'); return z.includes('UTC') ? z : ['UTC', ...z]; } catch { return FALLBACK_TIMEZONES; } }, []);
  const { register, handleSubmit, setValue, getValues, watch, formState: { errors, isSubmitting } } = useForm<V>({
    resolver: zodResolver(projectSchema),
    defaultValues: { name: project?.name ?? '', websiteUrl: project?.website_url ?? '', businessName: project?.business_name ?? '', industry: project?.industry ?? '',
      description: project?.description ?? '', currency: project?.currency ?? defaultCurrency, timezone: project?.timezone ?? '' },
  });
  // browser time zone as the default for NEW projects, set after mount so server and browser renders agree
  useEffect(() => { if (mode === 'create' && !getValues('timezone')) { try { setValue('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'); } catch { setValue('timezone', 'UTC'); } } }, [mode, getValues, setValue]);
  useEffect(() => { if (!file) { setPreview(null); return; } const u = URL.createObjectURL(file); setPreview(u); return () => URL.revokeObjectURL(u); }, [file]);

  const pick = (f: File | undefined) => {
    setError(null);
    if (!f) return setFile(null);
    if (!TYPES[f.type]) { setFile(null); return setError('Logo must be a PNG, JPEG or WebP image.'); }
    if (f.size > MAX_LOGO) { setFile(null); return setError('Logo must be 1 MB or smaller.'); }
    setFile(f); setRemoveLogo(false);
  };

  const onSubmit = async (v: V) => {
    setError(null); setOk(false);
    const supabase = createClient();
    const fields = { name: v.name, website_url: v.websiteUrl || null, business_name: v.businessName || null, industry: v.industry || null, description: v.description || null, currency: v.currency, timezone: v.timezone };
    let id = project?.id;
    if (mode === 'create') {
      const { data, error } = await supabase.from('projects').insert({ ...fields, user_id: userId }).select('id').single();
      if (error) return setError(friendly(error));
      id = data.id;
    } else {
      const { error } = await supabase.from('projects').update(fields).eq('id', id!);
      if (error) return setError(friendly(error));
    }
    // logo: upload new, or remove the old one. Failures here do not undo the saved project.
    let logoMsg: string | null = null;
    const oldPath = project?.logo_path ?? null;
    if (file) {
      const path = `${userId}/${id}/logo-${Date.now()}.${TYPES[file.type]}`;
      const up = await supabase.storage.from(LOGO_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (up.error) logoMsg = `Project saved, but the logo upload failed: ${up.error.message}`;
      else {
        const { error } = await supabase.from('projects').update({ logo_path: path }).eq('id', id!);
        if (error) logoMsg = `Project saved, but the logo could not be attached: ${error.message}`;
        else if (oldPath) await supabase.storage.from(LOGO_BUCKET).remove([oldPath]);
      }
    } else if (removeLogo && oldPath) {
      const { error } = await supabase.from('projects').update({ logo_path: null }).eq('id', id!);
      if (!error) await supabase.storage.from(LOGO_BUCKET).remove([oldPath]);
    }
    if (mode === 'create') { router.push(`/p/${id}/dashboard`); router.refresh(); return; }
    if (logoMsg) setError(logoMsg); else { setOk(true); toast.success('Project saved.'); }
    setFile(null); setRemoveLogo(false); if (fileRef.current) fileRef.current.value = '';
    router.refresh(); onSaved?.();
  };

  const shownLogo = removeLogo ? null : preview ?? logoUrl;
  const name = watch('name');
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      {error && <Notice kind="error">{error}</Notice>}
            <div className="grid gap-4 md:grid-cols-2">
        <Field label="Project name *" error={errors.name?.message}><Input {...register('name')} placeholder="e.g. My Online Store" autoComplete="off" /></Field>
        <Field label="Website URL" error={errors.websiteUrl?.message}><Input {...register('websiteUrl')} placeholder="https://yourstore.com" inputMode="url" autoComplete="off" /></Field>
        <Field label="Business name" error={errors.businessName?.message}><Input {...register('businessName')} autoComplete="off" /></Field>
        <Field label="Business type / industry" error={errors.industry?.message}>
          <Input {...register('industry')} list="industry-options" placeholder="Choose or type your own" autoComplete="off" />
        </Field>
        <datalist id="industry-options">{INDUSTRY_SUGGESTIONS.map((i) => <option key={i} value={i} />)}</datalist>
        <Field label="Currency *" error={errors.currency?.message}>
          <select className={sel} {...register('currency')}>{CURRENCY_LIST.map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}</select>
        </Field>
        <Field label="Time zone *" error={errors.timezone?.message}>
          <select className={sel} {...register('timezone')}><option value="">Choose…</option>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</select>
        </Field>
      </div>
      <Field label="Description" error={errors.description?.message}>
        <textarea rows={3} {...register('description')} className="w-full rounded-md border border-champagne bg-cream p-3 text-sm outline-none focus:ring-2 focus:ring-dusty" placeholder="What does this business sell, and what are you testing?" />
      </Field>
      <div className="flex flex-wrap items-center gap-4 rounded-md border border-champagne p-3">
        <Avatar name={name || 'Project'} url={shownLogo} size={56} />
        <div className="space-y-1 text-sm">
          <p className="font-medium">Logo (optional)</p>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Project logo" onChange={(e) => pick(e.target.files?.[0])} />
          <p className="text-xs text-charcoal/60">PNG, JPEG or WebP, up to 1 MB. Stored privately.</p>
          {mode === 'edit' && (logoUrl || project?.logo_path) && !file && (
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={removeLogo} onChange={(e) => setRemoveLogo(e.target.checked)} />Remove current logo</label>)}
        </div>
      </div>
      {mode === 'edit' && <p className="text-xs text-charcoal/60">Changing the currency only changes how amounts are labelled and formatted. Existing amounts are <strong>not converted</strong>.</p>}
      <div className="flex gap-2">
        <Button type="submit" loading={isSubmitting}>{isSubmitting ? 'Saving…' : mode === 'create' ? 'Create project' : 'Save changes'}</Button>
        {mode === 'create' && <Button type="button" variant="outline" onClick={() => router.push('/projects')}>Cancel</Button>}
      </div>
    </form>
  );
}

function friendly(e: { code?: string; message: string }) {
  if (e.code === '23505') return 'You already have a project with that name.';
  if (e.code === '53400') return 'You have reached the project limit for your plan.';
  if (e.code === '22023' && /time zone/i.test(e.message)) return 'That time zone is not recognised.';
  return friendlyDbError(e);
}
