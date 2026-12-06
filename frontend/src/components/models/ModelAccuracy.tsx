import type { Accuracy } from '@/components/earth/models/types';
import { ACCURACY_LABEL } from '@/components/earth/models/resolve';

const TITLE: Record<Accuracy, string> = {
  exact: 'Verified model of this spacecraft (or of an identical spacecraft series).',
  representative: 'Model of the spacecraft family or class. Details and generation may differ from this object.',
  generic: 'Generalised geometry. It does not show what this object actually looks like.',
};

export function ModelAccuracy({ accuracy }: { accuracy: Accuracy }) {
  const cls = accuracy === 'exact' ? 'badge--good' : accuracy === 'representative' ? 'badge--accent' : 'badge--neutral';
  return <span className={`badge ${cls}`} title={TITLE[accuracy]}>{ACCURACY_LABEL[accuracy]}</span>;
}
