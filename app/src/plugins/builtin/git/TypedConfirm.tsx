import ConfirmPrompt from "../../../ui/ConfirmPrompt";

export default function TypedConfirm(props: {
  open: boolean;
  question: string;
  word: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <ConfirmPrompt {...props} />;
}
