'use client';

import React, { useState, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Alert, Badge, Button, Checkbox, IconButton, Input, Loading, Select } from '@/components/ui';
import { useForm } from 'react-hook-form';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import api from '@/services/api';
import { saveSession, saveOrganizations } from '@/services/auth';
import {
  AuthDivider,
  GOOGLE_SIGNUP_KEY,
  GoogleButton,
  type GoogleSignupHandoff,
} from '@/components/auth/GoogleButton';
import {
  Business as BusinessIcon,
  Groups as AgencyIcon,
  Person,
  Email,
  Lock,
  Domain,
  CheckCircle,
  Visibility,
  VisibilityOff,
  ArrowForward,
  ArrowBack,
} from '@/components/icons';
import ThemeToggle from '@/components/ThemeToggle';
import { COUNTRIES } from '@/config/countries';
import { allTimezones, detectedTimezone, localTimeIn, timezoneLabel } from '@/utils/timezone';

/** A familiar icon per known type; anything the owner adds later falls back. */
const accountTypeIcon = (key: string) => {
  const sx = { fontSize: 22 } as const;
  switch (key) {
    case 'agency':
      return <AgencyIcon sx={sx} />;
    case 'creator':
      return <Person sx={sx} />;
    default:
      return <BusinessIcon sx={sx} />;
  }
};

const schema = yup.object({
  accountType: yup.string().required('Please select account type'),
  firstName: yup.string().required('First name is required'),
  lastName: yup.string().required('Last name is required'),
  email: yup.string().email('Invalid email').required('Email is required'),
  password: yup
    .string()
    .min(8, 'Password must be at least 8 characters')
    .matches(/[A-Z]/, 'Must contain at least one uppercase letter')
    .matches(/[a-z]/, 'Must contain at least one lowercase letter')
    .matches(/[0-9]/, 'Must contain at least one number')
    .required('Password is required'),
  confirmPassword: yup
    .string()
    .oneOf([yup.ref('password')], 'Passwords must match')
    .required('Please confirm your password'),
  // A creator signs up as themselves: the workspace is named after them and the
  // slug derived from it, so neither field is asked for or required.
  organizationName: yup.string().when('accountType', {
    is: 'creator',
    then: (field) => field.optional(),
    otherwise: (field) => field.required('Organization name is required'),
  }),
  organizationSlug: yup.string().when('accountType', {
    is: 'creator',
    then: (field) => field.optional(),
    otherwise: (field) =>
      field
        .matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Only lowercase letters, numbers, and hyphens')
        .min(3, 'Must be at least 3 characters')
        .max(50, 'Must be less than 50 characters')
        .required('An organization ID is required'),
  }),
  acceptedPrivacyPolicy: yup
    .boolean()
    .oneOf([true], 'You must accept the privacy policy to create an account')
    .required(),
});

/** An account type offered on signup, as published by the platform owner. */
interface SignupAccountType {
  key: string;
  label: string;
  description?: string | null;
  requiresApproval: boolean;
  allowsClients: boolean;
  sortOrder: number;
}

interface RegisterForm {
  accountType: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  confirmPassword: string;
  // Optional: a creator's workspace is named after them, so neither is asked for.
  organizationName?: string;
  organizationSlug?: string;
  acceptedPrivacyPolicy: boolean;
}

// ISO 3166-1 alpha-2 country list (code + name).

/* The card entrances live in globals.css: soocify-fade-up, soocify-slide-in,
   soocify-pulse-scale. */

export default function RegisterPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [country, setCountry] = useState('');
  // Pre-filled from the browser: right most of the time, and still editable for
  // anyone signing up while travelling. Drives when a scheduled post or a
  // category queue slot actually fires, so it is asked for up front rather than
  // quietly defaulting to UTC.
  const [timezone, setTimezone] = useState(() => detectedTimezone());
  const timezoneOptions = React.useMemo(() => allTimezones(timezone), [timezone]);
  const [activeStep, setActiveStep] = useState(0);
  // Set once someone continues with Google: name, email and photo come from there,
  // and there is no password or email code to ask for.
  const [googleSignup, setGoogleSignup] = useState<GoogleSignupHandoff | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
  const [slugCheckLoading, setSlugCheckLoading] = useState(false);
  const [slugError, setSlugError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
    trigger,
    clearErrors,
    getValues,
  } = useForm<RegisterForm>({
    resolver: yupResolver(schema),
    defaultValues: {
      accountType: 'company',
      acceptedPrivacyPolicy: false,
    },
  });

  const accountType = watch('accountType');
  const acceptedPrivacyPolicy = watch('acceptedPrivacyPolicy');

  // The account types on offer are managed by the platform owner, so the form
  // asks the API rather than hardcoding company/agency.
  const [accountTypes, setAccountTypes] = useState<SignupAccountType[]>([]);
  const [accountTypesLoading, setAccountTypesLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await api.getSignupAccountTypes();
        if (!cancelled) setAccountTypes(response.data || []);
      } catch {
        // Signup still works with the types the backend already knows.
        if (!cancelled) setAccountTypes([]);
      } finally {
        if (!cancelled) setAccountTypesLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const selectedAccountType = accountTypes.find((type) => type.key === accountType);

  // A creator has no organization to describe, so that step is not shown to them.
  const isCreator = accountType === 'creator';

  // Steps are addressed by name rather than by number: a creator skips the
  // Organization step, and numbering around the gap is how off-by-one bugs get in.
  const STEP_IDS: readonly string[] = googleSignup
    ? isCreator
      ? ['type', 'finish']
      : ['type', 'organization', 'finish']
    : isCreator
      ? ['type', 'personal', 'security']
      : ['type', 'personal', 'organization', 'security'];

  const STEP_LABELS: Record<string, string> = {
    type: 'Account Type',
    personal: 'Personal Info',
    organization: 'Organization',
    security: 'Security',
    finish: 'Finish',
  };

  const steps = STEP_IDS.map((id) => STEP_LABELS[id]);
  const currentStep = STEP_IDS[activeStep] ?? STEP_IDS[0];

  useEffect(() => {
    const type = searchParams.get('type');
    if (type) {
      setValue('accountType', type);
    }
  }, [searchParams, setValue]);

  const firstName = watch('firstName');
  const lastName = watch('lastName');

  // What a creator's workspace will be called, shown so the derived slug is
  // not a surprise after signup. The server has the last word on the number.
  const derivedWorkspace = React.useMemo(() => {
    const name = `${firstName || ''} ${lastName || ''}`.trim();
    if (!name) return null;

    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50);

    return slug ? { name, slug } : null;
  }, [firstName, lastName]);

  const organizationName = watch('organizationName');
  const organizationSlug = watch('organizationSlug');

  // In your form component, add this effect to watch password changes
useEffect(() => {
  const subscription = watch((value, { name }) => {
    // Only re-check the match once the user has actually started typing a
    // confirmation, so typing the password alone doesn't flag the empty field.
    if ((name === 'password' || name === 'confirmPassword') && value.confirmPassword) {
      trigger('confirmPassword');
    }
  });
  return () => subscription.unsubscribe();
}, [watch, trigger]);

  useEffect(() => {
    if (organizationName) {
      const generated = organizationName
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '') // Remove all special characters except hyphens
        .replace(/\s+/g, '-') // Replace spaces with hyphens
        .replace(/-+/g, '-') // Replace multiple hyphens with single hyphen
        .replace(/^-+|-+$/g, '') // Remove leading/trailing hyphens
        .substring(0, 50);
      setValue('organizationSlug', generated);
    }
  }, [organizationName, setValue]);

  useEffect(() => {
    const checkSlug = async () => {
      if (organizationSlug && organizationSlug.length >= 3) {
        setSlugCheckLoading(true);
        setSlugError(null);
        try {
          const isValid = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(organizationSlug);
          if (!isValid) {
            setSlugAvailable(false);
            setSlugError('Invalid format');
          } else {
            const response = await api.checkSlugAvailability(organizationSlug);
            setSlugAvailable(response.data.available);
            if (!response.data.available) {
              setSlugError('That organization ID is already taken');
            }
          }
        } catch (err) {
          setSlugError('Failed to check availability');
        } finally {
          setSlugCheckLoading(false);
        }
      }
    };

    const debounce = setTimeout(checkSlug, 500);
    return () => clearTimeout(debounce);
  }, [organizationSlug]);

  // Fields owned by each step, used both to validate the step being left and to
  // clear stale errors on the step being entered.
  const FIELDS_BY_STEP: Record<string, (keyof RegisterForm)[]> = {
    type: ['accountType'],
    personal: ['firstName', 'lastName', 'email'],
    organization: ['organizationName', 'organizationSlug'],
    security: ['password', 'confirmPassword', 'acceptedPrivacyPolicy'],
    verify: [], // The code is not part of the react-hook-form schema.
    finish: ['firstName', 'lastName', 'acceptedPrivacyPolicy'],
  };

  const STEP_FIELDS: (keyof RegisterForm)[][] = STEP_IDS.map((id) => FIELDS_BY_STEP[id]);

  // Moving into a step should never show validation errors for fields the user
  // has not filled in yet (e.g. errors left over from an earlier submit attempt).
  const goToStep = (step: number) => {
    clearErrors(STEP_FIELDS[step] ?? []);
    setActiveStep(step);
  };

  const handleNext = async () => {
    const fieldsToValidate = STEP_FIELDS[activeStep] ?? [];

    const isValid = await trigger(fieldsToValidate);
    if (isValid) {
      goToStep(activeStep + 1);
    }
  };

  const handleBack = () => {
    goToStep(activeStep - 1);
  };

  /** Use a Google profile for this signup: fills the name and email, skips the password. */
  const startGoogleSignup = (handoff: GoogleSignupHandoff) => {
    setGoogleSignup(handoff);
    setValue('firstName', handoff.profile.firstName || '');
    setValue('lastName', handoff.profile.lastName || '');
    setValue('email', handoff.profile.email);
    // Not sent; only there so the shared form validation is satisfied.
    setValue('password', 'GoogleAccount1');
    setValue('confirmPassword', 'GoogleAccount1');
    setError(null);
    goToStep(0);
  };

  // Arriving from the sign-in page with a Google account that has no Soocify account yet.
  useEffect(() => {
    if (searchParams.get('google') !== '1') return;
    try {
      const raw = sessionStorage.getItem(GOOGLE_SIGNUP_KEY);
      if (raw) startGoogleSignup(JSON.parse(raw));
    } catch {
      /* nothing to resume */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const handleGoogleCredential = async (credential: string) => {
    setGoogleLoading(true);
    setError(null);
    try {
      const response = await api.googleSignIn(credential);
      const data = response.data;
      if (data?.needsSignup) {
        startGoogleSignup({ signupToken: data.signupToken, profile: data.profile });
        return;
      }
      if (data?.requiresTwoFactor) {
        // Already has an account with 2FA: the sign-in page asks for the code.
        router.push('/login');
        return;
      }
      // Already has an account: just sign them in.
      const { user, organization, organizations, accessToken, refreshToken } = data;
      saveSession({ accessToken, refreshToken }, { ...user, organization });
      if (organizations) saveOrganizations(organizations);
      window.location.href = data.landingPage || '/dashboard';
    } catch (err: any) {
      setError(err.response?.data?.message || 'Google sign-in failed. Please try again.');
    } finally {
      setGoogleLoading(false);
    }
  };

  const cancelGoogleSignup = () => {
    sessionStorage.removeItem(GOOGLE_SIGNUP_KEY);
    setGoogleSignup(null);
    setValue('email', '');
    setValue('password', '');
    setValue('confirmPassword', '');
    goToStep(0);
  };

  /** The last step of a Google signup: creates the account and signs in. */
  const submitGoogleSignup = async (data: RegisterForm) => {
    if (!googleSignup) return;
    if (slugAvailable === false && !isCreator) {
      setError('Please choose a different organization ID');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await api.googleRegister({
        signupToken: googleSignup.signupToken,
        accountType: data.accountType,
        firstName: data.firstName,
        lastName: data.lastName,
        organizationName: isCreator ? undefined : data.organizationName,
        organizationSlug: isCreator ? undefined : data.organizationSlug,
        acceptedPrivacyPolicy: data.acceptedPrivacyPolicy,
        country: country || undefined,
        timezone: timezone || undefined,
        referralCode: searchParams.get('ref') || undefined,
      });
      const { user, landingPage } = response.data;
      const accessToken = response.data.accessToken || response.data.access_token;
      const refreshToken = response.data.refreshToken || response.data.refresh_token;
      sessionStorage.removeItem(GOOGLE_SIGNUP_KEY);
      saveSession({ accessToken, refreshToken }, user);
      window.location.href = landingPage || '/dashboard';
    } catch (err: any) {
      const message = err.response?.data?.message;
      setError(Array.isArray(message) ? message.join(' ') : message || 'Could not create your account. Please try again.');
      if (err.response?.status === 401) cancelGoogleSignup();
    } finally {
      setLoading(false);
    }
  };

  const onSubmit = async (data: RegisterForm) => {
    if (googleSignup) return submitGoogleSignup(data);
    if (slugAvailable === false) {
      setError('Please choose a different organization ID');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      // Remove confirmPassword before sending to backend
      const { confirmPassword, ...registerData } = data;
      const response = await api.register({
        accountType: (registerData.accountType === 'agency' ? 'agency' : 'company'),
        email: registerData.email,
        password: registerData.password,
        firstName: registerData.firstName,
        lastName: registerData.lastName,
        organizationName: registerData.organizationName || '',
        organizationSlug: registerData.organizationSlug || '',
        acceptedPrivacyPolicy: registerData.acceptedPrivacyPolicy,
        country: country || undefined,
        timezone: timezone || undefined,
      });

      const payload = response.data?.data ?? response.data;
      const { user, landingPage } = payload;
      const accessToken = payload.accessToken || payload.access_token;
      const refreshToken = payload.refreshToken || payload.refresh_token;
      saveSession({ accessToken, refreshToken }, user);
      window.location.href = landingPage || '/dashboard';
    } catch (err: any) {
      const message = err.response?.data?.message;
      setError(Array.isArray(message) ? message.join(' ') : message || 'Registration failed. Please try again.');
      setLoading(false);
    }
  };

  const handleAccountTypeChange = (newType: string) => {
    setValue('accountType', newType, { shouldValidate: true });
  };

  const renderStepContent = () => {
    switch (currentStep) {
      case 'type':
        return (
          <div key="account-type-step" className="[animation:soocify-fade-up_0.5s_ease-out]">
            {googleSignup ? (
              <GoogleProfileCard handoff={googleSignup} onCancel={cancelGoogleSignup} />
            ) : (
              <GoogleButton
                text="signup_with"
                onCredential={handleGoogleCredential}
                disabled={googleLoading}
                after={<AuthDivider label="or sign up with email" />}
              />
            )}
            <h2 className="mb-4 text-base font-semibold text-text">What best describes you?</h2>
            {accountTypesLoading ? (
              <div className="flex justify-center py-8">
                <Loading />
              </div>
            ) : (
              <div className="mb-4 flex flex-col gap-2">
                {accountTypes.map((type) => {
                  const chosen = accountType === type.key;

                  return (
                    <button
                      key={type.key}
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => handleAccountTypeChange(type.key)}
                      className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                        chosen
                          ? 'border-brand bg-brand/10'
                          : 'border-border hover:bg-surface-muted'
                      }`}
                    >
                      <span
                        className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${
                          chosen ? 'bg-brand text-white' : 'bg-surface-sunken text-text-muted'
                        }`}
                      >
                        {accountTypeIcon(type.key)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-text">{type.label}</span>
                          {type.requiresApproval && (
                            <Badge tone="info">Reviewed before publishing</Badge>
                          )}
                        </span>
                        {type.description && (
                          <span className="block text-xs text-text-muted">{type.description}</span>
                        )}
                      </span>
                      {chosen && <CheckCircle fontSize="small" className="shrink-0 text-brand" />}
                    </button>
                  );
                })}
              </div>
            )}
            {selectedAccountType?.requiresApproval && (
              <Alert tone="info" className="mb-4">
                {selectedAccountType.label} accounts are free. You can connect your social
                accounts and prepare posts straight away — publishing unlocks once our team
                approves your account.
              </Alert>
            )}
          </div>
        );

      case 'personal':
        return (
          <div key="personal-info-step" className="[animation:soocify-fade-up_0.5s_ease-out]">
            <h2 className="mb-4 text-base font-semibold text-text">About you</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="First Name"
                {...register('firstName')}
                error={errors.firstName?.message}
              />
              <Input
                label="Last Name"
                {...register('lastName')}
                error={errors.lastName?.message}
              />
              <Input
                fieldClassName="sm:col-span-2"
                label="Email"
                type="email"
                {...register('email')}
                error={errors.email?.message}
                icon={<Email fontSize="small" />}
              />
            </div>

            {isCreator && derivedWorkspace && (
              <Alert tone="info" className="mt-4">
                Your workspace will be called <strong>{derivedWorkspace.name}</strong>. If that
                name is taken, a number is added.
              </Alert>
            )}

            {/* A creator skips the Organization step, which is the only other place
                this is asked — but scheduling still needs a real timezone. */}
            {isCreator && (
              <Select
                label="Timezone"
                fieldClassName="mt-4"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                hint={`Local time ${localTimeIn(timezone)} — when a scheduled post or category queue slot actually fires.`}
              >
                {timezoneOptions.map((zone) => (
                  <option key={zone} value={zone}>
                    {timezoneLabel(zone)}
                  </option>
                ))}
              </Select>
            )}
          </div>
        );

      case 'organization':
        return (
          <div key="organization-step" className="[animation:soocify-fade-up_0.5s_ease-out]">
            <h2 className="mb-4 text-base font-semibold text-text">Your organization</h2>
            <Input
              label="Organization Name"
              type="text"
              autoComplete="off"
              fieldClassName="mb-4"
              {...register('organizationName')}
              error={errors.organizationName?.message}
              icon={<Domain fontSize="small" />}
            />

            <Select
              label="Country"
              fieldClassName="mb-4"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
            >
              <option value="">Select country</option>
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </Select>

            <Input
              label="Organization ID"
              type="text"
              autoComplete="off"
              value={organizationSlug || ''}
              {...register('organizationSlug')}
              onChange={(e) => {
                // Remove special characters as user types
                const value = e.target.value
                  .toLowerCase()
                  .replace(/[^a-z0-9-]/g, '')
                  .replace(/--+/g, '-')
                  .replace(/^-/, '');
                setValue('organizationSlug', value, { shouldValidate: true });
              }}
              error={
                errors.organizationSlug?.message ||
                (slugAvailable === false ? slugError || 'That ID is taken' : undefined)
              }
              hint={slugAvailable === true ? 'Available!' : undefined}
              trailing={
                slugCheckLoading ? (
                  <Loading />
                ) : slugAvailable === true ? (
                  <CheckCircle fontSize="small" className="text-success" />
                ) : null
              }
            />
            <p className="mt-2 text-xs text-text-muted">
              {/* An identifier, not an address: everything is served from one origin,
                  so this names the organization rather than locating it. */}
              A short name for your organization. Letters, numbers and hyphens.
            </p>
          </div>
        );

      case 'security':
        return (
          <div key="security-step" className="[animation:soocify-fade-up_0.5s_ease-out]">
            <h2 className="mb-4 text-base font-semibold text-text">Choose a password</h2>
            <Input
              label="Password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              fieldClassName="mb-4"
              {...register('password')}
              error={errors.password?.message}
              icon={<Lock fontSize="small" />}
              trailing={
                <IconButton
                  label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? (
                    <VisibilityOff fontSize="small" />
                  ) : (
                    <Visibility fontSize="small" />
                  )}
                </IconButton>
              }
            />

            <Input
              label="Confirm Password"
              type={showConfirmPassword ? 'text' : 'password'}
              autoComplete="new-password"
              {...register('confirmPassword')}
              error={errors.confirmPassword?.message}
              icon={<Lock fontSize="small" />}
              trailing={
                <IconButton
                  label={showConfirmPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                >
                  {showConfirmPassword ? (
                    <VisibilityOff fontSize="small" />
                  ) : (
                    <Visibility fontSize="small" />
                  )}
                </IconButton>
              }
            />

            <ul className="m-0 mt-3 grid list-none grid-cols-2 gap-1 p-0">
                {(
                  [
                    ['At least 8 characters', (watch('password')?.length ?? 0) >= 8],
                    ['One uppercase letter', /[A-Z]/.test(watch('password') || '')],
                    ['One lowercase letter', /[a-z]/.test(watch('password') || '')],
                    ['One number', /[0-9]/.test(watch('password') || '')],
                  ] as [string, boolean][]
                ).map(([label, met]) => (
                  <li
                    key={label}
                    className={`flex items-center gap-1.5 text-xs ${met ? 'text-success' : 'text-text-muted'}`}
                  >
                    <CheckCircle sx={{ fontSize: 14 }} className={met ? '' : 'opacity-30'} />
                    {label}
                  </li>
                ))}
            </ul>

            <div className="mt-5">
              <Checkbox
                checked={!!acceptedPrivacyPolicy}
                onChange={(checked) =>
                  setValue('acceptedPrivacyPolicy', checked, { shouldValidate: true })
                }
                label={
                  <span className="text-sm">
                    I have read and accept the{' '}
                    <Link href={process.env.NEXT_PUBLIC_PRIVACY_URL || '#'} target="_blank" className="text-brand hover:underline">
                      Privacy Policy
                    </Link>{' '}
                    and the{' '}
                    <Link href={process.env.NEXT_PUBLIC_TERMS_URL || '#'} target="_blank" className="text-brand hover:underline">
                      Terms of Service
                    </Link>
                    .
                  </span>
                }
              />
              {errors.acceptedPrivacyPolicy && (
                <p className="ml-7 text-xs text-danger">
                  {errors.acceptedPrivacyPolicy.message}
                </p>
              )}
            </div>
          </div>
        );

      case 'finish':
        return (
          <div key="finish-step" className="[animation:soocify-fade-up_0.5s_ease-out]">
            {googleSignup && <GoogleProfileCard handoff={googleSignup} onCancel={cancelGoogleSignup} />}
            <h2 className="mb-1 text-base font-semibold text-text">Almost done</h2>
            <p className="mb-4 text-sm text-text-muted">
              Check your name. Your email and photo come from Google, and you sign in with Google,
              so there is no password to set.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="First Name" {...register('firstName')} error={errors.firstName?.message} />
              <Input label="Last Name" {...register('lastName')} error={errors.lastName?.message} />
            </div>

            {isCreator && derivedWorkspace && (
              <Alert tone="info" className="mt-4">
                Your workspace will be called <strong>{derivedWorkspace.name}</strong>. If that
                name is taken, a number is added.
              </Alert>
            )}

            <Select
              label="Timezone"
              fieldClassName="mt-4"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              hint={`Local time ${localTimeIn(timezone)} — when a scheduled post or category queue slot actually fires.`}
            >
              {timezoneOptions.map((zone) => (
                <option key={zone} value={zone}>
                  {timezoneLabel(zone)}
                </option>
              ))}
            </Select>

            <div className="mt-5">
              <Checkbox
                checked={!!acceptedPrivacyPolicy}
                onChange={(checked) =>
                  setValue('acceptedPrivacyPolicy', checked, { shouldValidate: true })
                }
                label={
                  <span className="text-sm">
                    I have read and accept the{' '}
                    <Link href={process.env.NEXT_PUBLIC_PRIVACY_URL || '#'} target="_blank" className="text-brand hover:underline">
                      Privacy Policy
                    </Link>{' '}
                    and the{' '}
                    <Link href={process.env.NEXT_PUBLIC_TERMS_URL || '#'} target="_blank" className="text-brand hover:underline">
                      Terms of Service
                    </Link>
                    .
                  </span>
                }
              />
              {errors.acceptedPrivacyPolicy && (
                <p className="ml-7 text-xs text-danger">{errors.acceptedPrivacyPolicy.message}</p>
              )}
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-canvas py-16">

      <div className="absolute left-4 top-4 z-10">
        <Link
          href="/"
          className="flex items-center gap-2 no-underline"
        >
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-lg font-bold text-white">
            S
          </span>
          <span className="hidden text-base font-semibold tracking-tight text-text sm:block">Soocify</span>
        </Link>
      </div>
      <div className="absolute right-4 top-4 z-10">
        <ThemeToggle />
      </div>

      <main className="relative mx-auto w-full max-w-xl px-4">
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm [animation:soocify-fade-up_0.4s_ease-out] sm:p-8">
          <div className="mb-6">
            <h1 className="mb-1.5 text-2xl font-semibold tracking-tight text-text">
              Create your account
            </h1>
            <p className="text-sm text-text-muted">
              Set up your self-hosted Soocify workspace
            </p>
          </div>

          {/* Every step visible: a numbered circle per step joined by a line, the
              name centred beneath on one line, so nothing wraps in a narrow card.
              Finished steps can be clicked to go back. */}
          <ol className="m-0 mb-6 grid list-none p-0" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
            {steps.map((label, index) => {
              const done = index < activeStep;
              const current = index === activeStep;
              return (
                <li key={label} className="relative">
                  {/* The joining line, from this circle's centre to the next one's. */}
                  {index < steps.length - 1 && (
                    <span
                      aria-hidden
                      className={`absolute left-1/2 top-3.5 h-px w-full ${done ? 'bg-brand' : 'bg-border'}`}
                    />
                  )}
                  <button
                    type="button"
                    disabled={!done}
                    onClick={() => goToStep(index)}
                    aria-current={current ? 'step' : undefined}
                    className={`relative flex w-full flex-col items-center ${done ? 'cursor-pointer' : 'cursor-default'}`}
                  >
                    <span
                      className={`grid size-7 place-items-center rounded-full text-xs font-semibold ring-4 ring-surface ${
                        done || current
                          ? 'bg-brand text-white'
                          : 'border border-border bg-surface text-text-muted'
                      }`}
                    >
                      {done ? <CheckCircle sx={{ fontSize: 16 }} /> : index + 1}
                    </span>
                    <span
                      className={`mt-1.5 block max-w-full truncate px-1 text-xs ${
                        current
                          ? 'font-semibold text-text'
                          : done
                            ? 'text-text'
                            : 'text-text-muted'
                      }`}
                    >
                      {label}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          {error && (
            <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          <form onSubmit={handleSubmit(onSubmit)}>
            {renderStepContent()}

            <div className="mt-6 flex justify-between">
              <Button
                className={activeStep === 0 ? 'invisible' : undefined}
                disabled={activeStep === 0}
                onClick={handleBack}
                icon={<ArrowBack fontSize="small" />}
              >
                Back
              </Button>

              {currentStep === 'finish' || currentStep === 'security' ? (
                <Button
                  // Its own key: reusing the "Next" button's element let the click that
                  // opened this step count as a submit.
                  key="register-submit"
                  type="submit"
                  variant="primary"
                  loading={loading}
                  disabled={!isCreator && slugAvailable === false}
                >
                  Create account
                </Button>
              ) : (
                <Button key="next" type="button" variant="primary" onClick={handleNext}>
                  Next
                  <ArrowForward fontSize="small" />
                </Button>
              )}
            </div>
          </form>

          <p className="mt-6 border-t border-border pt-5 text-center text-sm text-text-muted">
            Already have an account?{' '}
            <Link href="/login" className="font-semibold text-brand no-underline hover:underline">
              Sign in
            </Link>
          </p>
        </div>

      </main>
    </div>
  );
}

/** Who is signing up, from their Google account, with a way to use email instead. */
function GoogleProfileCard({
  handoff,
  onCancel,
}: {
  handoff: GoogleSignupHandoff;
  onCancel: () => void;
}) {
  const { profile } = handoff;
  const name = `${profile.firstName || ''} ${profile.lastName || ''}`.trim() || profile.email;
  return (
    <div className="mb-5 flex items-center gap-3 rounded-xl border border-border bg-surface-sunken p-3">
      {profile.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={profile.avatarUrl}
          alt=""
          referrerPolicy="no-referrer"
          className="size-10 shrink-0 rounded-full object-cover"
        />
      ) : (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-text">{name}</p>
        <p className="truncate text-xs text-text-muted">{profile.email} · from Google</p>
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="shrink-0 text-xs font-medium text-text-muted underline-offset-2 hover:text-text hover:underline"
      >
        Use email instead
      </button>
    </div>
  );
}
