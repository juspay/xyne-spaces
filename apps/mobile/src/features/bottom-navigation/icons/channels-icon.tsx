import * as React from 'react';
import Svg, { G, Path, type SvgProps } from 'react-native-svg';

import { ICON_SIZE, neutral } from '@/src/design-system';

import { NAV_ICON_STROKE_WIDTH } from '../constants';

function ChannelsIcon({
  width = ICON_SIZE.lg,
  height = ICON_SIZE.lg,
  color = neutral[900],
  strokeWidth = NAV_ICON_STROKE_WIDTH,
  ...props
}: SvgProps): React.ReactElement {
  const stroke = props.stroke ?? color;

  return (
    <Svg width={width} height={height} viewBox='0 0 24 24' fill='none' {...props}>
      <G>
        <Path
          d='M21.9282 11H16.9231C16.4133 11 16 11.4133 16 11.9231C16 13.6224 14.6224 15 12.9231 15H11.0769C9.37759 15 8 13.6224 8 11.9231C8 11.4133 7.58672 11 7.07692 11H2.07181M2.07181 11C2.05181 11.0726 2.03591 11.1464 2.02421 11.2209C2 11.3751 2 11.5333 2 11.8498V12C2 14.8003 2 16.2004 2.54497 17.27C3.02433 18.2108 3.78924 18.9757 4.73005 19.455C5.79961 20 7.19974 20 10 20H14C16.8003 20 18.2004 20 19.27 19.455C20.2108 18.9757 20.9757 18.2108 21.455 17.27C22 16.2004 22 14.8003 22 12V11.8498C22 11.5333 22 11.3751 21.9758 11.2209C21.9641 11.1464 21.9482 11.0726 21.9282 11C21.9114 10.9392 21.8918 10.8792 21.8694 10.8202C21.8139 10.6744 21.7354 10.5369 21.5784 10.2622L19.8427 7.22471C19.1716 6.05024 18.836 5.463 18.3645 5.03578C17.9473 4.65778 17.455 4.37211 16.9199 4.19743C16.315 4 15.6386 4 14.2859 4H9.71406C8.36136 4 7.68501 4 7.08014 4.19743C6.54497 4.37211 6.0527 4.65778 5.63552 5.03578C5.164 5.463 4.82844 6.05024 4.15731 7.22471L2.42162 10.2622C2.2646 10.5369 2.18609 10.6743 2.13061 10.8202C2.10817 10.8792 2.08856 10.9392 2.07181 11Z'
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      </G>
    </Svg>
  );
}

export default ChannelsIcon;
