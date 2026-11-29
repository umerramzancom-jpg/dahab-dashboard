'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { createClient } from '@/lib/supabase/client';
import { signupSchema } from '@/lib/schemas';
import { Button } from '@/components/ui/button';
import { Field, Input, Notice } from '@/components/ui/input';
import type { z } from 'zod';

type V = z.infer<typeof signupSchema>;
export default function SignupPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [checkEmail, setCheckEmail] = useState(false);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({ resolver: zodResolver(signupSchema) });
  const onSubmit = async (v: V) => {
    setError(null);
    const { data, error } = await createClient().auth.signUp({
      email: v.email, password: v.password,
      options: { data: { full_name: v.fullName }, emailRedirectTo: `${location.origin}/auth/callback` },
    });
    if (error) return setError(error.message);
    if (data.session) { router.replace('/dashboard'); router.refresh(); } else setCheckEmail(true); // email confirmation enabled
  };
  if (checkEmail) return <Notice kind="ok">Check your email and click the confirmation link, then log in.</Notice>;
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      <h2 className="text-lg font-medium">Create account</h2>
      {error && <Notice kind="error">{error}</Notice>}
      <Field label="Full name" error={errors.fullName?.message}><Input autoComplete="name" {...register('fullName')} /></Field>
      <Field label="Email" error={errors.email?.message}><Input type="email" autoComplete="email" {...register('email')} /></Field>
      <Field label="Password" error={errors.password?.message}><Input type="password" autoComplete="new-password" {...register('password')} /></Field>
      <Button type="submit" className="w-full" disabled={isSubmitting}>{isSubmitting ? 'Creating…' : 'Sign up'}</Button>
      <p className="text-sm">Already registered? <Link href="/login" className="underline">Log in</Link></p>
    </form>
  );
}
