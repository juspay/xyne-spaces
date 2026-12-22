import type { ReactElement, ReactNode } from 'react';
import Svg, { Circle, Defs, G, Mask, Path, Rect, type PathProps } from 'react-native-svg';

import { ICON_SIZE } from '@/src/design-system';

/** Drawn like a lucide icon: a square of `size`, in `color`. */
export type GlyphProps = { size?: number; color?: string };

const SIZE = ICON_SIZE.lg;
const COLOR = '#232229';

/* Kubai Two-tone by Kubai087,
 * https://github.com/kubai087/kubai-icons/blob/master/LICENSE-ICONS */

/** One person. */
export function PersonGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Svg width={size} height={size} viewBox='0 0 16 16' fill='none'>
      <G transform='translate(-.664 -.664) scale(1.083)'>
        <Path fill={color} d='M5 5A3 3 0 1 1 11 5A3 3 0 1 1 5 5Z' />
        <Path
          fill={color}
          opacity={0.4}
          d='M2 12.846C2 10.722 3.722 9 5.846 9L10.154 9C12.278 9 14 10.722 14 12.846L14 12.846C14 13.483 13.483 14 12.846 14L3.154 14C2.517 14 2 13.483 2 12.846Z'
        />
      </G>
    </Svg>
  );
}

const PEOPLE_FRONT_HEAD = 'M3.563 7.5A2.25 2.25 0 1 1 8.063 7.5A2.25 2.25 0 1 1 3.563 7.5Z';
const PEOPLE_FRONT_BODY =
  'M2 12.917C2 11.72 2.97 10.75 4.167 10.75L7.458 10.75C8.655 10.75 9.625 11.72 9.625 12.917L9.625 12.917C9.625 13.515 9.14 14 8.542 14L3.083 14C2.485 14 2 13.515 2 12.917Z';

/** People: a person in front of another, the one behind cut clear of the one in front. */
export function PeopleGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Svg width={size} height={size} viewBox='0 0 16 16' fill='none'>
      <Defs>
        <Mask id='behind' x='-2' y='-2' width='20' height='20' maskUnits='userSpaceOnUse'>
          <Rect x='-2' y='-2' width='20' height='20' fill='#fff' />
          {[PEOPLE_FRONT_HEAD, PEOPLE_FRONT_BODY].map(d => (
            <Path
              key={d}
              d={d}
              fill='#000'
              stroke='#000'
              strokeLinejoin='round'
              strokeWidth={1.846}
            />
          ))}
        </Mask>
      </Defs>
      <G transform='translate(-.664 -.664) scale(1.083)'>
        <G mask='url(#behind)'>
          <Path
            fill={color}
            opacity={0.4}
            d='M8 4.25A2.25 2.25 0 1 1 12.5 4.25A2.25 2.25 0 1 1 8 4.25ZM6.5 11.25C6.5 10.671 6.5 9.257 7.379 8.379C8.257 7.5 9.671 7.5 10.25 7.5L10.25 7.5C10.829 7.5 12.243 7.5 13.121 8.379C14 9.257 14 10.671 14 11.25L14 11.833C14 12.415 14 13.121 13.561 13.561C13.121 14 12.415 14 11.833 14L8.667 14C8.085 14 7.379 14 6.939 13.561C6.5 13.121 6.5 12.415 6.5 11.833Z'
          />
        </G>
        <Path fill={color} d={PEOPLE_FRONT_HEAD} />
        <Path fill={color} opacity={0.4} d={PEOPLE_FRONT_BODY} />
      </G>
    </Svg>
  );
}

/* Huge Icons by Hugeicons (MIT). Lines 1.5 wide; a path's caps and joins as drawn. */

const ROUND = { strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

function Line({
  size,
  color,
  children,
}: Required<GlyphProps> & { children: ReactNode }): ReactElement {
  return (
    <Svg width={size} height={size} viewBox='0 0 24 24' fill='none'>
      <G stroke={color} strokeWidth={1.5}>
        {children}
      </G>
    </Svg>
  );
}

/** One stroke of a line icon. */
function Stroke(props: Omit<PathProps, 'stroke' | 'fill'>): ReactElement {
  return <Path fill='none' {...props} />;
}

/** A channel's #. */
export function HashGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M10 3L8 21m8-18l-2 18M4 9h16M4 15h16' />
    </Line>
  );
}

/** A padlock, for a private channel. */
export function LockGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M16.496 9V6.5a4.5 4.5 0 1 0-9 0V9' />
      <Stroke
        strokeLinecap='round'
        d='M13.496 9h-3c-2.334 0-3.502 0-4.386.472a4 4 0 0 0-1.642 1.643c-.472.883-.472 2.05-.472 4.386c0 2.334 0 3.501.473 4.385a4 4 0 0 0 1.642 1.642C6.995 22 8.162 22 10.496 22h3c2.334 0 3.502 0 4.385-.472a4 4 0 0 0 1.642-1.642c.473-.884.473-2.051.473-4.386s0-3.502-.473-4.386a4 4 0 0 0-1.642-1.642C16.998 9 15.831 9 13.496 9Z'
      />
      <Circle cx={11.996} cy={15.5} r={2} fill='none' />
    </Line>
  );
}

/** A magnifier. */
export function SearchGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Svg width={size} height={size} viewBox='0 0 24 24' fill='none'>
      <Path stroke={color} strokeWidth={1.5} d='M17 10a7 7 0 1 1-14 0a7 7 0 0 1 14 0Z' />
      <Path
        fill={color}
        d='M20.47 21.53a.75.75 0 1 0 1.06-1.06L21 21zM15 15l-.53.53l6 6L21 21l.53-.53l-6-6z'
      />
    </Svg>
  );
}

/** A bell, for muting. */
export function BellGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M16 18a4 4 0 0 1-8 0' />
      <Stroke d='M4.437 18h15.125c.728 0 1.092 0 1.303-.105a1 1 0 0 0 .531-1.106c-.05-.23-.277-.514-.731-1.082l-.17-.213c-.456-.57-.684-.854-.877-1.153a7 7 0 0 1-1.082-3.087c-.037-.354-.037-.719-.037-1.448V8.5c0-.464 0-.696-.012-.892a6 6 0 0 0-5.595-5.595C12.696 2 12.464 2 11.999 2c-.464 0-.696 0-.892.013a6 6 0 0 0-5.595 5.595c-.012.196-.012.428-.012.892v1.306c0 .73 0 1.094-.037 1.448a7 7 0 0 1-1.082 3.087c-.193.299-.421.584-.877 1.153l-.17.213c-.454.568-.682.852-.731 1.082a1 1 0 0 0 .531 1.106c.21.105.575.105 1.303.105Z' />
    </Line>
  );
}

/** A bell struck through, for unmuting. */
export function BellOffGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M16 18a4 4 0 0 1-8 0' />
      <Stroke
        strokeLinecap='round'
        d='M8 3.126a6 6 0 0 1 3.107-1.113C11.303 2 11.535 2 12 2c.464 0 .696 0 .892.013a6 6 0 0 1 5.595 5.595c.013.196.013.428.013.892v1.306c0 .73 0 1.094.036 1.448a7 7 0 0 0 1.082 3.087c.193.299.421.584.877 1.153l.17.213l.234.293M18 18H4.437c-.728 0-1.092 0-1.303-.105a1 1 0 0 1-.531-1.106c.05-.23.277-.514.731-1.082l.17-.213c.456-.57.684-.854.877-1.153a7 7 0 0 0 1.082-3.087c.037-.354.037-.719.037-1.448V8.5c0-.464 0-.696.012-.892c.037-.561.15-1.1.33-1.608'
      />
      <Stroke {...ROUND} d='m2 2l20 20' />
    </Line>
  );
}

/** An office building: a block of windows with a lower wing beside it. */
export function OfficeGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        strokeLinecap='round'
        d='M14 8v14H8c-2.828 0-4.243 0-5.121-.879C2 20.243 2 18.828 2 16V8c0-2.828 0-4.243.879-5.121C3.757 2 5.172 2 8 2s4.243 0 5.121.879C14 3.757 14 5.172 14 8Zm-7.5 3h-1m5 0h-1m-3-4h-1m1 8h-1m5-8h-1m1 8h-1m9 0h-1m1-4h-1M14 8h4c1.886 0 2.828 0 3.414.586S22 10.114 22 12v6c0 1.886 0 2.828-.586 3.414S19.886 22 18 22h-4z'
      />
    </Line>
  );
}

/** A desktop computer: a screen on a stand. */
export function ComputerGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M14 21h2m-2 0a1.5 1.5 0 0 1-1.5-1.5V17H12m2 4h-4m0 0H8m2 0a1.5 1.5 0 0 0 1.5-1.5V17h.5m0 0v4m4-18H8c-2.828 0-4.243 0-5.121.879C2 4.757 2 6.172 2 9v2c0 2.828 0 4.243.879 5.121C3.757 17 5.172 17 8 17h8c2.828 0 4.243 0 5.121-.879C22 15.243 22 13.828 22 11V9c0-2.828 0-4.243-.879-5.121C20.243 3 18.828 3 16 3'
      />
    </Line>
  );
}

/** A phone, its notch at the top. */
export function SmartphoneGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M13.493 2h-3c-2.357 0-3.536 0-4.268.733c-.732.732-.732 1.91-.732 4.267v10c0 2.358 0 3.536.732 4.268s1.91.732 4.268.732h3c2.357 0 3.536 0 4.268-.732s.732-1.91.732-4.268V7c0-2.357 0-3.535-.732-4.267S15.85 2 13.493 2'
      />
      <Stroke {...ROUND} d='M13.993 2h-4l.223.448a1 1 0 0 0 .895.552h1.764a1 1 0 0 0 .894-.552z' />
    </Line>
  );
}

/** An @, for mentions. */
export function AtGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        strokeLinecap='round'
        d='M15.6 8.4v4.5a2.7 2.7 0 1 0 5.4 0V12a9 9 0 1 0-3.6 7.2M15.6 12a3.6 3.6 0 1 1-7.2 0a3.6 3.6 0 0 1 7.2 0Z'
      />
    </Line>
  );
}

/** A person with a cog: who may do what. */
export function UserCogGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M19.67 16.26c.21.365.33.788.33 1.24s-.12.875-.329 1.24A2.5 2.5 0 0 1 17.5 20m-2.17-3.74c-.21.365-.33.788-.33 1.24s.12.875.329 1.24A2.5 2.5 0 0 0 17.5 20m0 0v1.5m0-6.5c.93 0 1.74.507 2.17 1.26M17.5 15c-.93 0-1.74.507-2.17 1.26M17.5 15v-1.5m3.5 2l-1.33.76M14 19.5l1.329-.76M21 19.5l-1.329-.76M14 15.5l1.33.76M2.5 18.5v-2.03c0-1.242.56-2.46 1.69-2.975C5.568 12.866 7.222 12.5 9 12.5c1.054 0 2.065.129 3 .364'
      />
      <Circle cx='9' cy='6' r='3.5' fill='none' {...ROUND} />
    </Line>
  );
}

/** An archive box: a lid over a box with a handle. */
export function ArchiveGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M4.5 8h15c.465 0 .697 0 .89-.038a2 2 0 0 0 1.572-1.572C22 6.197 22 5.965 22 5.5s0-.697-.038-.89a2 2 0 0 0-1.572-1.572C20.197 3 19.965 3 19.5 3h-15c-.465 0-.697 0-.89.038A2 2 0 0 0 2.038 4.61C2 4.803 2 5.035 2 5.5s0 .697.038.89A2 2 0 0 0 3.61 7.962C3.803 8 4.035 8 4.5 8m9.5 4h-4'
      />
      <Stroke
        {...ROUND}
        d='M3.5 8h17l-.574 7.46c-.202 2.628-.303 3.942-1.166 4.741c-.862.799-2.18.799-4.816.799h-3.888c-2.636 0-3.954 0-4.816-.799c-.863-.799-.964-2.113-1.166-4.74z'
      />
    </Line>
  );
}

/** The archive box with a turning arrow: bring it back out. */
export function ArchiveRestoreGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M4.5 7.5h15c.465 0 .697 0 .89-.038a2 2 0 0 0 1.572-1.572C22 5.697 22 5.465 22 5c0-.464 0-.697-.038-.89a2 2 0 0 0-1.572-1.57c-.193-.039-.425-.039-.89-.039h-15c-.465 0-.697 0-.89.039a2 2 0 0 0-1.572 1.57C2 4.303 2 4.536 2 5c0 .465 0 .697.038.89A2 2 0 0 0 3.61 7.462c.193.038.425.038.89.038m6.444 13h-.888c-2.636 0-3.954 0-4.816-.799c-.863-.798-.964-2.113-1.166-4.74L3.5 7.5h17l-.23 3'
      />
      <Stroke
        {...ROUND}
        d='M14 13.5V15c0 .943 0 1.415.293 1.707S15.057 17 16 17h1m-2.067 3c1 1 1.878 1.5 3.316 1.5a3.75 3.75 0 0 0 0-7.5c-1.633 0-2.75 1-3.75 2.5'
      />
    </Line>
  );
}

/** Files, one over another. */
export function FileGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M14.5 19h-2c-2.829 0-4.243 0-5.121-.879c-.88-.878-.88-2.293-.88-5.121V8c0-2.828 0-4.243.88-5.121C8.256 2 9.67 2 12.499 2h1.344c.818 0 1.226 0 1.594.152c.367.152.656.442 1.234 1.02l2.657 2.656c.578.578.867.868 1.02 1.235c.152.368.152.776.152 1.594V13c0 2.828 0 4.243-.879 5.121C18.743 19 17.328 19 14.5 19'
      />
      <Stroke
        {...ROUND}
        d='M15 2.5v1c0 1.886 0 2.828.586 3.414c.585.586 1.528.586 3.414.586h1M6.5 5a3 3 0 0 0-3 3v8c0 2.828 0 4.243.878 5.121C5.257 22 6.671 22 9.5 22h5a3 3 0 0 0 3-3M10 11h4m-4 4h7'
      />
    </Line>
  );
}

/** A ticket. */
export function TicketGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        strokeLinejoin='round'
        d='M2.464 9.344c-.248 0-.475-.202-.464-.465c.067-1.542.255-2.546.78-3.34a4.7 4.7 0 0 1 1.11-1.174C5.055 3.5 6.7 3.5 9.992 3.5h4.014c3.292 0 4.937 0 6.104.865c.431.32.807.717 1.109 1.174c.525.794.713 1.798.78 3.34c.011.263-.216.465-.465.465c-1.386 0-2.51 1.189-2.51 2.656s1.124 2.656 2.51 2.656c.249 0 .476.202.465.466c-.067 1.541-.255 2.545-.78 3.34a4.7 4.7 0 0 1-1.11 1.173c-1.166.865-2.811.865-6.103.865H9.993c-3.292 0-4.937 0-6.104-.865a4.7 4.7 0 0 1-1.109-1.174c-.525-.794-.713-1.798-.78-3.34c-.011-.263.216-.465.464-.465c1.386 0 2.51-1.189 2.51-2.656S3.85 9.344 2.464 9.344Z'
      />
      <Stroke {...ROUND} d='M9 3.5v17' />
    </Line>
  );
}

/** A pin. */
export function PinGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='m3 21l5-5m5.259 2.871c-3.744-.85-7.28-4.386-8.13-8.13c-.135-.592-.202-.888-.007-1.369c.194-.48.433-.63.909-.927c1.076-.672 2.242-.886 3.451-.78c1.697.151 2.546.226 2.97.005c.423-.22.71-.736 1.286-1.767l.728-1.307c.48-.86.72-1.291 1.285-1.494s.905-.08 1.585.166a5.63 5.63 0 0 1 3.396 3.396c.246.68.369 1.02.166 1.585c-.203.564-.633.804-1.494 1.285l-1.337.745c-1.03.574-1.544.862-1.765 1.289c-.22.428-.14 1.258.02 2.918c.118 1.22-.085 2.394-.766 3.484c-.298.476-.447.714-.928.909c-.48.194-.777.127-1.37-.008'
      />
    </Line>
  );
}

/** A link. */
export function LinkGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M14.996 17h2a5 5 0 0 0 0-10h-2m-6 10h-2a5 5 0 0 1 0-10h2m-.5 5h7' />
    </Line>
  );
}

/** A phone. */
export function PhoneGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        strokeLinejoin='round'
        d='m8.043 9.89l.287-.344c.802-.963 1.203-1.444 1.347-1.98a2.53 2.53 0 0 0-.022-1.388c-.161-.532-.577-1-1.41-1.937c-.604-.68-.906-1.019-1.267-1.15a1.5 1.5 0 0 0-.95-.028c-.368.11-.69.43-1.332 1.074l-.82.82c-.452.451-.677.676-.792.99s-.092.594-.046 1.155c.605 7.375 6.485 13.256 13.86 13.86c.561.046.842.07 1.155-.046c.314-.115.54-.34.99-.791l.82-.82c.643-.643.965-.965 1.074-1.333a1.5 1.5 0 0 0-.028-.95c-.13-.361-.47-.663-1.15-1.267c-.936-.832-1.405-1.249-1.936-1.41a2.53 2.53 0 0 0-1.388-.022c-.537.144-1.018.545-1.98 1.348l-.345.287A9.49 9.49 0 0 1 8.043 9.89Z'
      />
    </Line>
  );
}

/** A plus, for adding. */
export function PlusGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M11.992 4v16m8-8h-16' />
    </Line>
  );
}

/** A star, for starring. */
export function StarGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M12.797 2.905c.458.665 1.15 1.803 1.854 3.14c.543 1.032.815 1.548 1.204 1.825c.39.276.957.361 2.092.531c1.573.236 2.734.491 3.4.654a.86.86 0 0 1 .65.845a.9.9 0 0 1-.236.611c-.697.767-1.412 1.573-2.29 2.45c-.866.864-1.299 1.296-1.446 1.765c-.147.47-.042 1.053.169 2.22a48 48 0 0 1 .498 3.476a.98.98 0 0 1-1.15 1.06c-.492-.124-1.623-.697-3.417-1.758c-1.053-.622-1.579-.932-2.126-.932s-1.072.31-2.125.932c-1.794 1.06-2.924 1.634-3.416 1.758a.98.98 0 0 1-1.15-1.06a48 48 0 0 1 .498-3.475c.21-1.168.316-1.752.169-2.22c-.147-.47-.58-.902-1.445-1.766c-.879-.877-1.594-1.683-2.29-2.45a.9.9 0 0 1-.238-.61c0-.4.263-.75.651-.846a39 39 0 0 1 3.4-.654c1.135-.17 1.703-.255 2.092-.531c.39-.277.66-.793 1.204-1.825c.703-1.337 1.396-2.475 1.854-3.14A.96.96 0 0 1 12 2.5a.96.96 0 0 1 .797.405'
      />
    </Line>
  );
}

/** A star struck through, for unstarring. */
export function StarOffGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M9.948 4.947a29 29 0 0 1 1.255-2.042A.96.96 0 0 1 12 2.5a.96.96 0 0 1 .797.405c.458.665 1.15 1.803 1.854 3.14c.543 1.032.815 1.548 1.204 1.825c.39.276.957.361 2.092.531c1.573.236 2.734.491 3.4.654a.86.86 0 0 1 .65.845a.9.9 0 0 1-.236.611c-.697.767-1.412 1.573-2.29 2.45c-.3.299-.547.546-.75.76M7.975 7.973c-.385.198-.942.282-1.921.428a39 39 0 0 0-3.4.654a.86.86 0 0 0-.65.845c0 .226.084.444.236.611c.697.767 1.412 1.573 2.29 2.45c.866.864 1.299 1.296 1.446 1.765c.147.47.042 1.053-.169 2.22a48 48 0 0 0-.498 3.476a.98.98 0 0 0 1.15 1.06c.492-.124 1.622-.697 3.416-1.758c1.053-.621 1.579-.932 2.125-.932c.547 0 1.073.31 2.126.932c1.794 1.06 2.925 1.634 3.417 1.758q.082.02.166.018a.98.98 0 0 0 .984-1.078a46 46 0 0 0-.252-1.983M2.5 2.5l19 19'
      />
    </Line>
  );
}

/** Layers with an arrow up, for moving to a section. */
export function LayersUpGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='m15.89 11.5l3.397 1.56C21.096 13.892 22 14.308 22 15s-.904 1.109-2.713 1.94l-4.893 2.247c-1.18.542-1.77.813-2.394.813s-1.214-.271-2.394-.813l-4.893-2.248C2.904 16.11 2 15.693 2 15s.904-1.109 2.713-1.94L8.11 11.5m3.89-7V15m3-8c-.59-.607-2.16-3-3-3S9.59 6.393 9 7'
      />
    </Line>
  );
}

/** Two sheets, for copying. */
export function CopyGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M7.5 14.5c0-3.3 0-4.95 1.025-5.975S11.2 7.5 14.5 7.5s4.95 0 5.975 1.025S21.5 11.2 21.5 14.5s0 4.95-1.025 5.975S17.8 21.5 14.5 21.5s-4.95 0-5.975-1.025S7.5 17.8 7.5 14.5'
      />
      <Stroke
        {...ROUND}
        d='M7.5 16.5c-1.396 0-2.095 0-2.656-.196a3.5 3.5 0 0 1-2.148-2.148C2.5 13.595 2.5 12.896 2.5 11.5v-2c0-3.3 0-4.95 1.025-5.975S6.2 2.5 9.5 2.5h2c1.396 0 2.095 0 2.656.196a3.5 3.5 0 0 1 2.148 2.148c.196.561.196 1.26.196 2.656'
      />
    </Line>
  );
}

/** A cog, for settings. */
export function SettingsGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke d='M3.956 10.583L3.033 9.07a1.5 1.5 0 0 1-.016-1.538l.618-1.062a1.5 1.5 0 0 1 1.327-.744l1.73.035a1.07 1.07 0 0 0 .651-.214Q8.023 5.05 8.8 4.7c.212-.094.392-.25.505-.452l.815-1.47a1.5 1.5 0 0 1 1.311-.771h1.263a1.5 1.5 0 0 1 1.31.772l.816 1.469c.113.203.293.358.505.452a8 8 0 0 1 1.457.847c.19.14.417.22.652.214l1.73-.035a1.5 1.5 0 0 1 1.326.744l.619 1.062a1.5 1.5 0 0 1-.017 1.538l-.923 1.512c-.12.197-.167.43-.146.66a8.3 8.3 0 0 1 0 1.529c-.021.23.025.463.146.66l.923 1.513a1.5 1.5 0 0 1 .016 1.537l-.618 1.062a1.5 1.5 0 0 1-1.327.745l-1.73-.036a1.07 1.07 0 0 0-.651.214a8 8 0 0 1-1.457.847c-.212.095-.392.25-.505.453l-.815 1.469a1.5 1.5 0 0 1-1.311.772H11.43a1.5 1.5 0 0 1-1.31-.772l-.816-1.47a1.07 1.07 0 0 0-.505-.452a8 8 0 0 1-1.457-.847a1.07 1.07 0 0 0-.652-.214l-1.73.036a1.5 1.5 0 0 1-1.326-.745l-.618-1.062a1.5 1.5 0 0 1 .016-1.537l.923-1.512c.121-.198.167-.431.146-.662a8.3 8.3 0 0 1 0-1.527a1.07 1.07 0 0 0-.146-.661Z' />
      <Circle cx={12.063} cy={12.008} r={3.5} fill='none' />
    </Line>
  );
}

/** A door with an arrow out, for leaving. */
export function SignOutGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M15.5 8.04c-.041-1.16-.178-1.885-.636-2.453c-.653-.812-1.77-1.066-4.004-1.576l-1-.228c-3.395-.774-5.092-1.161-6.226-.27C2.5 4.405 2.5 6.126 2.5 9.568v4.864c0 3.442 0 5.164 1.134 6.055s2.83.504 6.225-.27l1.002-.228c2.233-.51 3.35-.764 4.003-1.576c.458-.567.595-1.293.636-2.453m3-6.948s3 2.21 3 3s-3 3-3 3m2.5-3H8.5'
      />
    </Line>
  );
}

/** An easel, for canvases. */
export function CanvasGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        strokeLinejoin='round'
        d='M4 8c0-2.828 0-4.243 1.004-5.121S7.624 2 10.857 2h2.286c3.232 0 4.849 0 5.853.879C20 3.757 20 5.172 20 8v9H4z'
      />
      <Stroke strokeLinecap='round' d='M3 17h18' />
      <Stroke
        {...ROUND}
        d='M10.699 5.566c1.23-.176 3.268-.106 1.581 1.587c-2.108 2.115-5.272 6.876-1.581 5.29c3.69-1.588 5.272-.53 3.69 1.057'
      />
      <Stroke strokeLinecap='round' d='M12 17v4m-7 1l3-5m11 5l-3-5' />
    </Line>
  );
}

/** Sliders, for filters. */
export function FiltersGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M3 12h8m3-7h7m-9 14h9M3 5h7m0 0V3m0 2v2M3 19h5m0 0v-2m0 2v2m7-9h6m-6 0v-2m0 2v2'
      />
    </Line>
  );
}

/** A calendar with a plus, for scheduling. */
export function CalendarPlusGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M9.5 16h5M12 18.5v-5M16 2v4M8 2v4m-5 4h18m-8-6h-2C7.229 4 5.343 4 4.172 5.172S3 8.229 3 12v2c0 3.771 0 5.657 1.172 6.828S7.229 22 11 22h2c3.771 0 5.657 0 6.828-1.172S21 17.771 21 14v-2c0-3.771 0-5.657-1.172-6.828S16.771 4 13 4'
      />
    </Line>
  );
}

/** An arrow up and right, for a call made. */
export function ArrowUpRightGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M9 6.65s6.938-.542 7.915.435S17.35 15 17.35 15m-.85-7.5l-10 10' />
    </Line>
  );
}

/** An arrow down and left, for a call received. */
export function ArrowDownLeftGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M15 17.35s-6.938.542-7.915-.435S6.65 9 6.65 9m.85 7.5l10-10' />
    </Line>
  );
}

/** A page of text, for notes. */
export function FileTextGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M8 18h8m-8-4h8m-8-4h2m3-7.5V3c0 2.828 0 4.243.879 5.121C14.757 9 16.172 9 19 9h.5m.5 1.657V14c0 3.771 0 5.657-1.172 6.828S15.771 22 12 22s-5.657 0-6.828-1.172S4 17.771 4 14V9.456c0-3.245 0-4.868.886-5.967a4 4 0 0 1 .603-.603C6.59 2 8.211 2 11.456 2c.705 0 1.058 0 1.381.114q.1.036.197.082c.31.148.559.397 1.058.896l4.736 4.736c.579.578.867.868 1.02 1.235c.152.368.152.776.152 1.594'
      />
    </Line>
  );
}

/** A chevron pointing down. */
export function ChevronDownGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M18 9s-4.419 6-6 6s-6-6-6-6' />
    </Line>
  );
}

/** A chevron pointing up. */
export function ChevronUpGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M18 15s-4.419-6-6-6s-6 6-6 6' />
    </Line>
  );
}

/** A chevron pointing left, for going back. */
export function ChevronLeftGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M15 18s-6-4.419-6-6s6-6 6-6' />
    </Line>
  );
}

/** A chevron pointing right, for going on. */
export function ChevronRightGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M9 18s6-4.419 6-6s-6-6-6-6' />
    </Line>
  );
}

/** A speech bubble, for messaging. */
export function MessageGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        strokeLinecap='square'
        strokeLinejoin='round'
        d='M22 11.183c0 4.934-4.477 9.076-10 9.076c-.697 0-1.343-.176-2-.297c-.785.965-1.944 1.782-3.96 1.788c-.615.002-.922.003-1.072-.209s-.022-.574.235-1.299c.339-.957.37-1.998-.453-2.753C3.046 15.857 2 13.568 2 11.183C2 6.25 6.477 2.25 12 2.25s10 4 10 8.933Z'
      />
      <Stroke
        {...ROUND}
        d='M12.2 11.25H12m-4.3 0h-.2m9.2 0h-.2m-4.1 0a.4.4 0 1 1-.8 0a.4.4 0 0 1 .8 0m-4.5 0a.4.4 0 1 1-.8 0a.4.4 0 0 1 .8 0m9 0a.4.4 0 1 1-.8 0a.4.4 0 0 1 .8 0'
      />
    </Line>
  );
}

/** A pencil, for editing. */
export function PencilGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M3.492 18.985V20.5h1.515c1.226 0 1.84 0 2.39-.228c.552-.229.985-.662 1.852-1.53l9.864-9.863c.883-.883 1.324-1.324 1.373-1.866q.012-.135 0-.269c-.049-.541-.49-.983-1.373-1.865c-.882-.883-1.324-1.324-1.865-1.373a1.5 1.5 0 0 0-.27 0c-.54.049-.982.49-1.865 1.373L5.25 14.743c-.867.867-1.3 1.3-1.529 1.852c-.228.55-.228 1.164-.228 2.39m9.999-12.486l4 4m-5 10.001h8'
      />
    </Line>
  );
}

/** Two arrows round a loop, for repeating. */
export function RepeatGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M20.5 5.5h-11C5.787 5.5 3 8.185 3 12m.5 6.5h11c3.713 0 6.5-2.685 6.5-6.5'
      />
      <Stroke
        {...ROUND}
        d='M18.5 3S21 4.841 21 5.5S18.5 8 18.5 8m-13 8S3 17.841 3 18.5S5.5 21 5.5 21'
      />
    </Line>
  );
}

/** A bin, for deleting or cancelling. */
export function TrashGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M18.852 16.374L19.5 6h-15l.648 10.374c.167 2.666.25 3.999 1.116 4.813S8.466 22 11.137 22h1.726c2.671 0 4.007 0 4.873-.814c.866-.813.949-2.146 1.116-4.812M15.5 6H21m-5.5 0l-.128-1.023a3.398 3.398 0 0 0-6.744 0L8.5 6m7 0h-7M3 6h5.5m1 5v6m5-6v6'
      />
    </Line>
  );
}

/** An envelope, for email. */
export function MailGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke strokeLinejoin='round' d='m2 6l6.913 3.917c2.549 1.444 3.625 1.444 6.174 0L22 6' />
      <Stroke
        strokeLinejoin='round'
        d='M2.016 13.476c.065 3.065.098 4.598 1.229 5.733c1.131 1.136 2.705 1.175 5.854 1.254c1.94.05 3.862.05 5.802 0c3.149-.079 4.723-.118 5.854-1.254c1.131-1.135 1.164-2.668 1.23-5.733c.02-.986.02-1.966 0-2.952c-.066-3.065-.099-4.598-1.23-5.733c-1.131-1.136-2.705-1.175-5.854-1.254a115 115 0 0 0-5.802 0c-3.149.079-4.723.118-5.854 1.254c-1.131 1.135-1.164 2.668-1.23 5.733a69 69 0 0 0 0 2.952Z'
      />
    </Line>
  );
}

/** A minus. */
export function MinusGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M20 12H4' />
    </Line>
  );
}

/** A cross, for removing or closing. */
export function CloseGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M19 19L5 5.001M19 5L5 18.999' />
    </Line>
  );
}

/** A tick, for done. */
export function CheckGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='m5 14l3.5 3.5L19 6.5' />
    </Line>
  );
}

/** An arrow pointing right, for the next step. */
export function ArrowRightGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke {...ROUND} d='M18.5 12H5m8 6s6-4.419 6-6s-6-6-6-6' />
    </Line>
  );
}

/** A person with a plus, for adding people. */
export function UserAddGlyph({ size = SIZE, color = COLOR }: GlyphProps): ReactElement {
  return (
    <Line size={size} color={color}>
      <Stroke
        {...ROUND}
        d='M3 20.5c.284-3.694 3.3-6.78 7-6.962q.469-.023 1-.038l.995.066a7.5 7.5 0 0 1 2.005.412m4 1.522v6m3-3h-6'
      />
      <Circle cx={11} cy={6.5} r={4} fill='none' {...ROUND} />
    </Line>
  );
}
