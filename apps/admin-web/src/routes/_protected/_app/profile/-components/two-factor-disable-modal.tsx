import { ADMIN_AUTH_POLICY_CONFIG } from '@pkg/shared/policy';
import { FormLayout, FormSubmit, Modal, type ModalComponentProps, useAppForm } from '@pkg/web-core/ui';

import { useAuthControllerDisableTwoFactorV1 } from '~/.generated/api/endpoints/auth/auth';
import { AuthControllerDisableTwoFactorV1Body } from '~/.generated/api/zod/auth/auth';
import { Button } from '~/.generated/shadcn/components/ui';

export function ProfileTwoFactorDisableModal({ open, onOpenChange, close }: ModalComponentProps<boolean>) {
  const mutation = useAuthControllerDisableTwoFactorV1();
  const digits = ADMIN_AUTH_POLICY_CONFIG.twoFactorDigits;
  const form = useAppForm({
    defaultValues: { code: '' },
    validators: { onSubmit: AuthControllerDisableTwoFactorV1Body },
    onSubmit: async ({ value }) => {
      await mutation.mutateAsync({ data: value });
      close?.(true);
    },
  });

  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <Modal.Content size="sm">
        <Modal.Header>
          <Modal.Title>2단계 인증 해제</Modal.Title>
          <Modal.Description>계정 보호를 위해 인증 앱의 현재 코드를 확인한 뒤 해제합니다.</Modal.Description>
        </Modal.Header>
        <form.AppForm>
          <FormLayout
            onSubmit={() => form.handleSubmit()}
            className="grid gap-4"
          >
            <Modal.Body className="grid justify-items-center gap-4 py-2">
              <form.AppField name="code">
                {(field) => <field.OtpInput label="인증 코드" maxLength={digits} required />}
              </form.AppField>
            </Modal.Body>
            <Modal.Footer>
              <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => close?.(false)}>취소</Button>
              <FormSubmit variant="destructive" disabled={mutation.isPending}>2FA 해제</FormSubmit>
            </Modal.Footer>
          </FormLayout>
        </form.AppForm>
      </Modal.Content>
    </Modal>
  );
}
