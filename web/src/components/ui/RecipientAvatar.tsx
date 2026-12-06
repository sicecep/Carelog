/**
 * A care recipient's avatar: their photo when one is set, else the initial on
 * the caller's fill. `className` carries the size and shape both share;
 * `initialClassName` the fill and type of the initial fallback.
 */
export function RecipientAvatar({
  name,
  photoUrl,
  className,
  initialClassName,
}: {
  name: string;
  photoUrl?: string;
  className: string;
  initialClassName: string;
}) {
  if (photoUrl) {
    return (
      // Owner-uploaded photo on the media host; not optimised by next/image.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoUrl}
        alt=""
        aria-hidden="true"
        data-testid="recipient-photo"
        className={`${className} shrink-0 object-cover`}
      />
    );
  }
  return (
    <span aria-hidden="true" className={`${className} flex shrink-0 items-center justify-center ${initialClassName}`}>
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}
