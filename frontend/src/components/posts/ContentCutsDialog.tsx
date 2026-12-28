'use client';

import { Button, Modal } from '@/components/ui';

/**
 * "Some of this post won't fit": lists what each platform will cut, and lets the
 * author go back or carry on. Open while `cuts` is non-empty and an action is waiting.
 */
export function ContentCutsDialog({
  open,
  cuts,
  onCancel,
  onContinue,
}: {
  open: boolean;
  cuts: string[];
  onCancel: () => void;
  onContinue: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      size="md"
      title="Some of this post won't fit"
      footer={
        <>
          <Button onClick={onCancel}>Go back and edit</Button>
          <Button variant="primary" onClick={onContinue}>
            Continue anyway
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-text-muted">
        These platforms have limits this post goes over. It will still go out, with these cut:
      </p>
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-text">
        {cuts.map((cut) => (
          <li key={cut}>{cut}</li>
        ))}
      </ul>
    </Modal>
  );
}
