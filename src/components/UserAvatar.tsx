import { useEffect, useRef, useState } from 'react';

interface UserAvatarProps {
  src?: string | null;
  alt: string;
  initials: string;
  className?: string;
}

export function UserAvatar({ src, alt, initials, className = '' }: UserAvatarProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const retriedSrcRef = useRef<string | null>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(false);
  }, [src]);

  const handleError = () => {
    setFailed(true);
    setLoaded(false);
    if (src && retriedSrcRef.current !== src) {
      retriedSrcRef.current = src;
      window.dispatchEvent(new CustomEvent('kadam-avatar-refresh'));
    }
  };

  return (
    <div
      className={`relative rounded-full overflow-hidden bg-[#D91B23] border border-[#3A3A3A] flex items-center justify-center text-white font-bold shrink-0 ${className}`}
    >
      {src && !failed ? (
        <>
          {!loaded && (
            <span
              aria-hidden="true"
              className="absolute inset-0 bg-[#2C2C2C] animate-pulse flex items-center justify-center"
            >
              <span>{initials}</span>
            </span>
          )}
          <img
            key={src}
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            onLoad={() => {
              setLoaded(true);
              setFailed(false);
            }}
            onError={handleError}
            className={`w-full h-full object-cover transition-opacity duration-150 ${
              loaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </>
      ) : (
        <span>{initials}</span>
      )}
    </div>
  );
}
