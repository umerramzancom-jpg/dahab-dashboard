'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createClient } from '@/lib/supabase/client';
import { CURRENCY_LIST } from '@/lib/currencies';
import { profileSchema } from '@/lib/schemas';
import { Button } from '@/components/ui/button';
import { Field, Input, Notice } from '@/components/ui/input';
import type { z } from 'zod';
import { Result } from '@/components/toast';

type V = z.infer<typeof profileSchema>;
export function ProfileForm({ userId, email, created, initial }: { userId: string; email: string; created: string; initial: V }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({ resolver: zodResolver(profileSchema), defaultValues: initial });
  const onSubmit = async (v: V) => {
    setMsg(null);
    const { error } = await createClient().from('profiles').update({
      full_name: v.fullName, business_name: v.businessName || null, preferred_currency: v.currency,
    }).eq('id', userId);
    if (error) return setMsg({ kind: 'error', text: error.message });
    setMsg({ kind: 'ok', text: 'Profile saved.' }); router.refresh();
  };
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      <Result msg={msg} />
      <Field label="Full name" error={errors.fullName?.message}><Input {...register('fullName')} /></Field>
      <Field label="Email (change not supported yet)"><Input value={email} disabled readOnly /></Field>
      <Field label="Business name" error={errors.businessName?.message}><Input {...register('businessName')} /></Field>
      <Field label="Default currency for new projects" error={errors.currency?.message}>
        <select className="h-10 w-full rounded-md border border-champagne bg-cream px-3 text-sm" {...register('currency')}>
          {CURRENCY_LIST.map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}
        </select>
      </Field>
      <p className="text-xs text-brown">Member since {new Date(created).toLocaleDateString()}</p>
      <Button type="submit" loading={isSubmitting}>{isSubmitting ? 'Saving…' : 'Save'}</Button>
    </form>
  );
}
