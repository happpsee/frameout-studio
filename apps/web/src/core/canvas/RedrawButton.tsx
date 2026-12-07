// 照着重画首帧: on a video refused for a real face, the button that has Ark redraw its first frame.
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import { formatYuan } from '../generation/pricing';

export type Redraw = { reason: string; price: number | null; run: () => void };

export default function RedrawButton(props: Redraw & { busy: boolean }) {
  return (
    <button
      type="button"
      className="fo-small-button"
      title={props.reason}
      disabled={props.busy}
      onClick={props.run}
    >
      <Icon name="sparkles" />
      <span>
        {msg('照着重画首帧', 'Redraw the first frame')}
        {props.price !== null && ` ≈${formatYuan(props.price)}`}
      </span>
    </button>
  );
}
