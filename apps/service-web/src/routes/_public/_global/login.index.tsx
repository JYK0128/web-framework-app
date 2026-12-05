import { ApplicationError, getValidationFieldErrors, z } from '@pkg/shared/common';
import { SERVICE_AUTH_POLICY_CONFIG } from '@pkg/shared/policy';
import { useI18n } from '@pkg/web-core/context';
import { Card, CardContent, CardHeader, CardTitle, FormLayout, FormSubmit, ScreenLayout, Separator, useAppForm } from '@pkg/web-core/ui';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate, useRouter } from '@tanstack/react-router';
import { useState } from 'react';

import { getAuthControllerMeV1QueryKey, useAuthControllerLoginV1, useAuthControllerRequestEmailVerificationV1, useOAuthControllerProvidersV1 } from '~/.generated/api/endpoints/auth/auth';
import { AuthControllerLoginV1Body, AuthControllerRequestEmailVerificationV1Body } from '~/.generated/api/zod/auth/auth';

export const Route = createFileRoute('/_public/_global/login/')({
  validateSearch: z.object({ callback: z.string().optional(), error: z.string().optional() }),
  beforeLoad: ({ context, search }) => {
    if (context.user) throw redirect({ href: resolveDestination(search.callback), replace: true });
  },
  component: LoginPage,
});

function LoginPage() {
  const { i18n, t } = useI18n();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { callback, error } = Route.useSearch();
  const destination = resolveDestination(callback);
  const oauthErrorMessage = error && i18n.exists(`error.${error}`) ? t(`error.${error}`) : null;
  const policy = SERVICE_AUTH_POLICY_CONFIG;
  const oauthProvidersQuery = useOAuthControllerProvidersV1({ query: { enabled: policy.oauthAvailable } });
  const loginMutation = useAuthControllerLoginV1();
  const emailVerificationMutation = useAuthControllerRequestEmailVerificationV1();
  const [emailVerificationMessage, setEmailVerificationMessage] = useState('');
  const oauthProviders = oauthProvidersQuery.data?.items ?? [];
  const hasCredentialLogin = policy.credentialAvailable;
  const hasOAuthLogin = policy.oauthAvailable && oauthProviders.length > 0;
  const hasLoginMethod = hasCredentialLogin || hasOAuthLogin;
  const showNoLoginMethods = !hasCredentialLogin
    && (!policy.oauthAvailable || (oauthProvidersQuery.isFetched && !hasOAuthLogin));

  const form = useAppForm({
    defaultValues: { email: '', password: '', rememberMe: false },
    validators: { onSubmit: AuthControllerLoginV1Body.extend({ rememberMe: z.boolean() }) },
    onSubmit: async ({ value }) => {
      try {
        const result = await loginMutation.mutateAsync({
          data: {
            email: value.email.trim(),
            password: value.password,
            rememberMe: value.rememberMe,
          },
        });
        if (result.requiresTwoFactor) {
          await navigate({
            to: '/login/2fa',
            search: { callback: destination },
            state: { twoFactorChallengeToken: result.twoFactorChallengeToken },
          });
          return;
        }
        queryClient.removeQueries({ queryKey: getAuthControllerMeV1QueryKey() });
        await router.invalidate();
        await navigate({ href: destination, replace: true });
      }
      catch (error) {
        if (error instanceof ApplicationError && error.details) {
          const fields = getValidationFieldErrors(error.details);
          form.setErrorMap({
            onSubmit: { fields },
          });
        }
        else {
          throw error;
        }
      }
    },
  });

  const emailVerificationForm = useAppForm({
    defaultValues: { email: '' },
    validators: { onSubmit: AuthControllerRequestEmailVerificationV1Body },
    onSubmit: async ({ value }) => {
      setEmailVerificationMessage('');
      try {
        await emailVerificationMutation.mutateAsync({ data: { email: value.email.trim().toLowerCase() } });
        setEmailVerificationMessage(t('app.auth.login.verificationResendSent'));
      }
      catch (error) {
        if (error instanceof ApplicationError) setEmailVerificationMessage(error.translate(i18n));
        else throw error;
      }
    },
  });

  return (
    <ScreenLayout.Root>
      <ScreenLayout.Content size="md" className="h-auto">
        <Card className="
          grid max-h-full w-full grid-rows-[auto_minmax(0,1fr)] shadow-xl
        "
        >
          <CardHeader className="space-y-1">
            <CardTitle className="text-2xl font-bold tracking-tight">{t('app.auth.login.title')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 overflow-hidden p-6">
            {oauthErrorMessage && (
              <p role="alert" className="text-sm text-destructive">
                {oauthErrorMessage}
              </p>
            )}
            {error === 'EMAIL_VERIFICATION_REQUIRED' && (
              <emailVerificationForm.AppForm>
                <FormLayout
                  id="service-email-verification-resend-form"
                  onSubmit={() => emailVerificationForm.handleSubmit()}
                  className="gap-3"
                >
                  <p className="text-sm text-muted-foreground">{t('app.auth.login.verificationResendHint')}</p>
                  <emailVerificationForm.AppField name="email">
                    {(field) => (
                      <field.Input
                        type="email"
                        label={t('app.auth.login.email')}
                        placeholder="user@example.com"
                        autoComplete="email"
                        required
                      />
                    )}
                  </emailVerificationForm.AppField>
                  {emailVerificationMessage && (
                    <p
                      role="status"
                      className="text-sm"
                    >
                      {emailVerificationMessage}
                    </p>
                  )}
                  <FormSubmit variant="outline" disabled={emailVerificationMutation.isPending}>
                    {emailVerificationMutation.isPending
                      ? t('app.auth.login.verificationResendPending')
                      : t('app.auth.login.verificationResend')}
                  </FormSubmit>
                </FormLayout>
              </emailVerificationForm.AppForm>
            )}
            <form.AppForm>
              <FormLayout
                id="service-login-form"
                onSubmit={() => form.handleSubmit()}
                className="grid-cols-1 gap-4 flex-1 scroll-y"
              >
                {hasCredentialLogin && (
                  <div className="scroll-y grid content-start gap-4">
                    <form.AppField name="email">
                      {(field) => (
                        <field.Input
                          type="email"
                          label={t('app.auth.login.email')}
                          placeholder="user@example.com"
                          autoComplete="email"
                          required
                        />
                      )}
                    </form.AppField>
                    <form.AppField name="password">
                      {(field) => (
                        <field.Input
                          type="password"
                          label={t('app.auth.login.password')}
                          placeholder="••••••••"
                          autoComplete="current-password"
                          required
                        />
                      )}
                    </form.AppField>
                    <div className="flex items-center justify-between gap-2">
                      <form.AppField name="rememberMe">
                        {(field) => <field.Checkbox label={t('app.auth.login.remember')} showError={false} />}
                      </form.AppField>
                      <Link
                        to="/find-account"
                        className="
                          shrink-0 text-xs text-muted-foreground
                          hover:text-foreground hover:underline
                        "
                      >
                        {t('app.auth.login.findAccount')}
                      </Link>
                    </div>
                  </div>
                )}
                {hasLoginMethod && (
                  <div className="grid gap-6">
                    {hasCredentialLogin && (
                      <FormSubmit variant="default" className="w-full" disabled={loginMutation.isPending}>
                        <span>{loginMutation.isPending ? t('app.auth.login.pending') : t('app.auth.login.submit')}</span>
                      </FormSubmit>
                    )}
                    {hasOAuthLogin && (
                      <div className="grid gap-3">
                        {hasCredentialLogin && (
                          <div className="flex items-center gap-3">
                            <Separator className="h-px flex-1 bg-border" />
                            <span className="text-xs text-muted-foreground">{t('app.auth.login.or')}</span>
                            <Separator className="h-px flex-1 bg-border" />
                          </div>
                        )}
                        {oauthProviders.map((provider) => (
                          <a
                            key={provider.id}
                            href={`/api/v1/auth/oauth/${encodeURIComponent(provider.id)}?callback=${encodeURIComponent(destination)}`}
                            className="
                              flex h-10 items-center justify-center gap-2
                              rounded-md border px-4 py-2 text-sm font-medium
                              transition-colors
                              hover:bg-accent hover:text-accent-foreground
                            "
                            style={{ backgroundColor: provider.brandColor, color: provider.brandTextColor }}
                          >
                            {provider.iconUrl && (
                              <img
                                src={provider.iconUrl}
                                alt=""
                                className="size-5 object-contain"
                              />
                            )}
                            {t('app.auth.login.providerLogin', { provider: provider.name })}
                          </a>
                        ))}
                      </div>
                    )}
                    {policy.registrationAvailable && hasCredentialLogin && (
                      <div className="text-center text-sm">
                        <span className="text-muted-foreground">{t('app.auth.login.noAccount')}</span>
                        <Link
                          to="/register"
                          className="
                            ml-2 font-medium text-foreground underline
                            underline-offset-4
                          "
                        >
                          {t('app.auth.login.register')}
                        </Link>
                      </div>
                    )}
                  </div>
                )}
                {showNoLoginMethods && (
                  <p
                    role="status"
                    className="text-center text-sm text-muted-foreground"
                  >
                    {t('app.auth.login.noMethods')}
                  </p>
                )}
              </FormLayout>
            </form.AppForm>
          </CardContent>
        </Card>
      </ScreenLayout.Content>
      <ScreenLayout.Addon>
        <Link
          to="/"
          className="
            text-xs text-muted-foreground transition-colors
            hover:text-foreground
          "
        >
          ←
          {' '}
          {t('app.auth.login.home')}
        </Link>
      </ScreenLayout.Addon>
    </ScreenLayout.Root>
  );
}

function resolveDestination(callback?: string): string {
  if (!callback) return '/';
  try {
    const origin = 'https://service.invalid';
    const url = new URL(callback, origin);
    if (url.origin !== origin) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  }
  catch {
    return '/';
  }
}
