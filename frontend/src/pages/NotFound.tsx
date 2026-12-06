import { Link } from 'react-router-dom';
import { Empty } from '@/components/ui/States';

export default function NotFound() {
  return (
    <div className="page">
      <Empty title="This page does not exist" center action={<Link className="btn" to="/">Go to the overview</Link>}>
        The address may be mistyped, or the object or event was removed.
      </Empty>
    </div>
  );
}
