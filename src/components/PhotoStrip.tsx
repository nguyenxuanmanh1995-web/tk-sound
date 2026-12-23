import React, { useState } from 'react';

interface PhotoStripProps {
  photos: string[];
  onAdd: (photo: string) => void;
  onRemove: (index: number) => void;
}

/** Thu nhỏ ảnh (cạnh dài tối đa 1600px) để không làm đầy bộ nhớ app */
async function shrinkImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

export const PhotoStrip: React.FC<PhotoStripProps> = ({ photos, onAdd, onRemove }) => {
  const [viewing, setViewing] = useState<number | null>(null);
  const [error, setError] = useState('');

  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      onAdd(await shrinkImage(file));
      setError('');
    } catch {
      setError('Không đọc được ảnh, hãy chụp lại.');
    }
  };

  const buttonClass = 'flex-1 text-center rounded-lg py-2 text-xs font-medium border border-slate-700 bg-slate-800 text-slate-200';

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <label className={buttonClass}>
          Chụp ảnh
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={pick} />
        </label>
        <label className={buttonClass}>
          Chọn ảnh có sẵn
          <input type="file" accept="image/*" className="hidden" onChange={pick} />
        </label>
      </div>
      {error && <p className="text-[11px] text-rose-300">{error}</p>}
      {photos.length > 0 && (
        <div className="flex gap-2 overflow-x-auto">
          {photos.map((src, i) => (
            <img
              key={i}
              src={src}
              alt={`Ảnh ${i + 1}`}
              onClick={() => setViewing(i)}
              className="h-20 w-20 shrink-0 rounded-lg object-cover border border-slate-700"
            />
          ))}
        </div>
      )}
      {viewing !== null && photos[viewing] && (
        <div className="fixed inset-0 z-50 bg-black flex flex-col p-3 gap-3">
          <div className="flex-1 overflow-auto">
            <img src={photos[viewing]} alt="Ảnh đã chụp" className="w-full" />
          </div>
          <div className="flex gap-2 pb-4">
            <button onClick={() => setViewing(null)} className={buttonClass}>
              Đóng
            </button>
            <button
              onClick={() => {
                if (window.confirm('Xóa ảnh này?')) {
                  onRemove(viewing);
                  setViewing(null);
                }
              }}
              className="flex-1 rounded-lg py-2 text-xs font-medium border border-rose-800 text-rose-300"
            >
              Xóa ảnh
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
