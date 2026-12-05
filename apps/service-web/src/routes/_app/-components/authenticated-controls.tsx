import { ProfileDropdown, runAsyncAction } from '@pkg/web-core/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter } from '@tanstack/react-router';

import { useAuthControllerLogoutV1 } from '~/.generated/api/endpoints/auth/auth';
import type { MeResponse } from '~/.generated/api/model';

import { ServiceNotifications } from './service-notifications';

type AuthenticatedControlsProps = {
  user: MeResponse
  canAccessSupport: boolean
};

export function AuthenticatedControls({ user, canAccessSupport }: AuthenticatedControlsProps) {
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const logoutMutation = useAuthControllerLogoutV1();

  const logout = async () => {
    try {
      await logoutMutation.mutateAsync({ data: {} });
    }
    finally {
      queryClient.clear();
      await navigate({ to: '/', replace: true });
      await router.invalidate();
    }
  };

  return (
    <>
      <ServiceNotifications userId={user.id} canAccessSupport={canAccessSupport} />
      <ProfileDropdown
        user={user}
        logoutPending={logoutMutation.isPending}
        onProfile={() => runAsyncAction(() => navigate({ to: '/profile' }))}
        onLogout={() => runAsyncAction(logout)}
      />
    </>
  );
}
