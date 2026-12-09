import type { ReactElement } from 'react';
import Svg, { Path } from 'react-native-svg';

import {
  CALL_ENDED_ICON_SIZE,
  CALL_ICON_SIZE,
  CODE_HEADER_ICON_SIZE,
  CODE_SHOW_MORE_ICON_SIZE,
  SMART_LINK_ICON_SIZE,
  SWIPE_ASK_AI_ICON_SIZE,
  SYSTEM_GROUP_CHEVRON_SIZE,
} from '../constants/message-rows';

type IconProps = {
  color: string;
};

/** Figma "phone/phone-default": the live call's phone. */
export const PhoneIcon = ({ color }: IconProps): ReactElement => (
  <Svg width={CALL_ICON_SIZE} height={CALL_ICON_SIZE} viewBox='0 0 16 16' fill='none'>
    <Path
      d='M3.60488 8.64932C2.77992 7.2514 2.2375 5.62176 2.02329 3.80611C1.92922 3.00882 2.42346 2.16918 3.26489 2.03158C3.5293 1.98835 3.85621 1.99488 4.12512 2.01913C5.24721 2.12034 5.71106 3.11073 5.9573 4.07202C6.28701 5.35913 5.88535 6.72346 4.91089 7.62646C4.50764 8.00013 4.04037 8.31471 3.60488 8.64932ZM3.60488 8.64932C4.48271 10.1369 5.68045 11.362 7.14307 12.2698M7.14307 12.2698C8.5858 13.1652 10.2862 13.7518 12.1916 13.9767C12.9889 14.0708 13.8282 13.5762 13.9658 12.7348C14.013 12.4462 14.0073 12.1143 13.973 11.8241C13.8333 10.6439 12.697 10.1978 11.6829 9.9653C10.5275 9.70034 9.31554 10.0181 8.43858 10.8158C7.96256 11.2489 7.56438 11.7845 7.14307 12.2698Z'
      stroke={color}
      strokeWidth={1.33333}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "phone-cancel": the phone with a cross, heading an ended call. */
export const PhoneCancelIcon = ({ color }: IconProps): ReactElement => (
  <Svg width={CALL_ENDED_ICON_SIZE} height={CALL_ENDED_ICON_SIZE} viewBox='0 0 15 15' fill='none'>
    <Path
      d='M3.37957 8.10874C2.60618 6.79818 2.09766 5.2704 1.89683 3.56822C1.80865 2.82077 2.272 2.03361 3.06083 1.90461C3.30871 1.86407 3.6152 1.8702 3.8673 1.89294C4.91926 1.98782 5.35412 2.91631 5.58497 3.81752C5.89407 5.02418 5.51752 6.30324 4.60396 7.1498C4.22592 7.50012 3.78785 7.79504 3.37957 8.10874ZM3.37957 8.10874C4.20254 9.5033 5.32543 10.6519 6.69663 11.5029M6.69663 11.5029C8.04919 12.3424 9.64335 12.8923 11.4296 13.1031C12.1771 13.1914 12.964 12.7277 13.0929 11.9389C13.1371 11.6683 13.1319 11.3571 13.0997 11.0851C12.9687 9.97864 11.9034 9.56047 10.9528 9.34247C9.86952 9.09406 8.73332 9.39193 7.91117 10.1399C7.4649 10.5458 7.0916 11.048 6.69663 11.5029ZM9.06246 5.9375L10.625 4.375M10.625 4.375L12.1875 2.8125M10.625 4.375L9.06246 2.8125M10.625 4.375L12.1875 5.9375'
      stroke={color}
      strokeWidth={1.25}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "download": a code block's Download button. */
export const DownloadIcon = ({ color }: IconProps): ReactElement => (
  <Svg width={CODE_HEADER_ICON_SIZE} height={CODE_HEADER_ICON_SIZE} viewBox='0 0 16 16' fill='none'>
    <Path
      d='M2 10C2 11.8409 3.49238 13.3333 5.33333 13.3333H10.6667C12.5076 13.3333 14 11.8409 14 10M6 8.12564C6.4935 8.78364 7.066 9.37785 7.70429 9.89507C7.79061 9.96502 7.89531 10 8 10M10 8.12564C9.5065 8.78364 8.934 9.37785 8.29571 9.89507C8.20939 9.96502 8.10469 10 8 10M8 10V2.66667'
      stroke={color}
      strokeWidth={1.33333}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "copy": a code block's Copy button. */
export const CopyIcon = ({ color }: IconProps): ReactElement => (
  <Svg width={CODE_HEADER_ICON_SIZE} height={CODE_HEADER_ICON_SIZE} viewBox='0 0 16 16' fill='none'>
    <Path
      d='M11.2679 11.2679C11.425 11.2446 11.5649 11.213 11.6967 11.1702C12.7115 10.8405 13.5071 10.0449 13.8369 9.03006C14 8.52795 14 7.90752 14 6.66667C14 5.42581 14 4.80539 13.8369 4.30328C13.5071 3.28848 12.7115 2.49287 11.6967 2.16314C11.1946 2 10.5742 2 9.33333 2C8.09248 2 7.47205 2 6.96994 2.16314C5.95515 2.49287 5.15954 3.28848 4.82981 4.30328C4.787 4.43505 4.75542 4.57498 4.73212 4.73212M4.73212 4.73212C4.57498 4.75542 4.43505 4.787 4.30328 4.82981C3.28848 5.15954 2.49287 5.95515 2.16314 6.96994C2 7.47205 2 8.09248 2 9.33333C2 10.5742 2 11.1946 2.16314 11.6967C2.49287 12.7115 3.28848 13.5071 4.30328 13.8369C4.80539 14 5.42581 14 6.66667 14C7.90752 14 8.52795 14 9.03006 13.8369C10.0449 13.5071 10.8405 12.7115 11.1702 11.6967C11.213 11.5649 11.2446 11.425 11.2679 11.2679C11.3333 10.8262 11.3333 10.2485 11.3333 9.33333C11.3333 8.09248 11.3333 7.47205 11.1702 6.96994C10.8405 5.95515 10.0449 5.15954 9.03006 4.82981C8.52795 4.66667 7.90752 4.66667 6.66667 4.66667C5.75147 4.66667 5.17377 4.66667 4.73212 4.73212Z'
      stroke={color}
      strokeWidth={1.33333}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "chevron-big-down": leads a folded code block's "Show more". */
export const ChevronBigDownIcon = ({ color }: IconProps): ReactElement => (
  <Svg
    width={CODE_SHOW_MORE_ICON_SIZE}
    height={CODE_SHOW_MORE_ICON_SIZE}
    viewBox='0 0 12 12'
    fill='none'
  >
    <Path
      d='M3 4.5C3.7885 5.5904 4.71147 6.5682 5.74494 7.40858C5.89484 7.53047 6.10516 7.53047 6.25506 7.40858C7.28853 6.5682 8.2115 5.5904 9 4.5'
      stroke={color}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "chevron-down": folds and unfolds a grouped system line. */
export const ChevronDownIcon = ({ color }: IconProps): ReactElement => (
  <Svg
    width={SYSTEM_GROUP_CHEVRON_SIZE}
    height={SYSTEM_GROUP_CHEVRON_SIZE}
    viewBox='0 0 12 12'
    fill='none'
  >
    <Path
      d='M4 5.06958C4.53103 5.80052 5.15354 6.45522 5.85106 7.01668C5.93869 7.08721 6.06131 7.08721 6.14894 7.01668C6.84646 6.45522 7.46897 5.80052 8 5.06958'
      stroke={color}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "git/git-pull-request": a pull request's smart link. */
export const GitPullRequestIcon = ({ color }: IconProps): ReactElement => (
  <Svg width={SMART_LINK_ICON_SIZE} height={SMART_LINK_ICON_SIZE} viewBox='0 0 16 16' fill='none'>
    <Path
      d='M4 6V14M4 6C2.89543 6 2 5.10457 2 4C2 2.89543 2.89543 2 4 2C5.10457 2 6 2.89543 6 4C6 5.10457 5.10457 6 4 6ZM12 10C13.1046 10 14 10.8954 14 12C14 13.1046 13.1046 14 12 14C10.8954 14 10 13.1046 10 12C10 10.8954 10.8954 10 12 10ZM12 10V7.33333C12 5.49238 10.5076 4 8.66667 4'
      stroke={color}
      strokeWidth={1.33333}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** Figma "application/figma": a Figma design's smart link. */
export const FigmaIcon = ({ color }: IconProps): ReactElement => (
  <Svg width={SMART_LINK_ICON_SIZE} height={SMART_LINK_ICON_SIZE} viewBox='0 0 16 16' fill='none'>
    <Path
      d='M8 1.33333H5.66667C4.378 1.33333 3.33333 2.378 3.33333 3.66667C3.33333 4.95533 4.378 6 5.66667 6M8 1.33333V6M8 1.33333H10.3333C11.622 1.33333 12.6667 2.378 12.6667 3.66667C12.6667 4.95533 11.622 6 10.3333 6M8 6H5.66667M8 6V10.6667M8 6H10.3333M5.66667 6C4.378 6 3.33333 7.04467 3.33333 8.33333C3.33333 9.622 4.378 10.6667 5.66667 10.6667M8 10.6667H5.66667M8 10.6667V13C8 14.2887 6.95533 15.3333 5.66667 15.3333C4.378 15.3333 3.33333 14.2887 3.33333 13C3.33333 11.7113 4.378 10.6667 5.66667 10.6667M10.3333 6C11.622 6 12.6667 7.04467 12.6667 8.33333C12.6667 9.622 11.622 10.6667 10.3333 10.6667C9.04467 10.6667 8 9.622 8 8.33333C8 7.04467 9.04467 6 10.3333 6Z'
      stroke={color}
      strokeWidth={1.33333}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);

/** The four-point spark on the swipe-to-Ask-AI pill. */
export const SparkIcon = ({ color }: IconProps): ReactElement => (
  <Svg
    width={SWIPE_ASK_AI_ICON_SIZE}
    height={SWIPE_ASK_AI_ICON_SIZE}
    viewBox='0 0 20 20'
    fill='none'
  >
    <Path
      d='M10 2C10.1667 7.58333 12.4167 9.83333 18 10C12.4167 10.1667 10.1667 12.4167 10 18C9.83333 12.4167 7.58333 10.1667 2 10C7.58333 9.83333 9.83333 7.58333 10 2Z'
      stroke={color}
      strokeWidth={1.67}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Svg>
);
