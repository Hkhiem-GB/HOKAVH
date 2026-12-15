import type { AIProvider, GamePlatform } from '../types/workspace';

export type TranslationStyleInfo = {
  name: string;
  badge: string;
  summary: string;
  toneExample: string;
};

export const TRANSLATION_STYLES: TranslationStyleInfo[] = [
  {
    name: 'Tự nhiên',
    badge: 'Tiêu chuẩn',
    summary: 'Câu chữ mượt mà, tự nhiên như cách người Việt nói chuyện hằng ngày.',
    toneExample: '"Này, cậu ổn chứ? Đứng lên đi tiếp nào."',
  },
  {
    name: 'Đời thường / Học đường',
    badge: 'Gần gũi',
    summary: 'Xưng hô thân mật (tớ-cậu, anh-em, mày-tao đúng lúc), hợp game Slice of Life.',
    toneExample: '"Tan học rồi ghé quán quen làm ly trà sữa không?"',
  },
  {
    name: 'Ngọt ngào',
    badge: 'Lãng mạn',
    summary: 'Ấm áp, dịu dàng, giàu cảm xúc cho game tình cảm hoặc hẹn hò.',
    toneExample: '"Chỉ cần có cậu ở bên, mọi chuyện rồi sẽ ổn thôi."',
  },
  {
    name: 'Anime / Light Novel',
    badge: 'Nhịp Nhật',
    summary: 'Giữ nét biểu cảm đặc trưng của thoại Nhật Bản, trẻ trung và giàu cá tính.',
    toneExample: '"N-này! Đừng có tự tiện quyết định như vậy chứ!"',
  },
  {
    name: 'Hài hước',
    badge: 'Vui nhộn',
    summary: 'Linh hoạt, duyên dáng, truyền tải trọn vẹn câu đùa thay vì dịch từng chữ.',
    toneExample: '"Đừng nhìn tôi kiểu đó, túi tiền tôi cũng đang khóc thét đây."',
  },
  {
    name: 'Châm biếm / Cà khịa',
    badge: 'Sắc sảo',
    summary: 'Hóm hỉnh, mỉa mai nhẹ hoặc hài đen, rất hợp game indie và RPG nhiều lựa chọn.',
    toneExample: '"Tuyệt vời, lại thêm một kế hoạch chắc chắn toang nữa rồi."',
  },
  {
    name: 'Hành động',
    badge: 'Nhịp nhanh',
    summary: 'Ngắn gọn, dứt khoát, dồn dập cho game chiến đấu, bắn súng và sinh tồn.',
    toneExample: '"Né đòn ngay! Địch đang áp sát phía sau!"',
  },
  {
    name: 'Kiếm hiệp / Cổ trang',
    badge: 'Hán-Việt',
    summary: 'Dùng từ Hán-Việt, xưng hô tại hạ / các hạ / huynh đệ cho game võ lâm, tiên hiệp.',
    toneExample: '"Tại hạ đa tạ các hạ đã ra tay tương trợ."',
  },
  {
    name: 'Kỳ ảo / Sử thi (Fantasy)',
    badge: 'Trang trọng',
    summary: 'Hùng tráng, huyền bí, hợp RPG thế giới phép thuật, thần thoại phương Tây.',
    toneExample: '"Ánh sáng cổ xưa đang dần thức tỉnh nơi vùng đất bị lãng quên."',
  },
  {
    name: 'Khoa học viễn tưởng (Sci-Fi)',
    badge: 'Hiện đại',
    summary: 'Súc tích, chuẩn xác về thuật ngữ công nghệ, vũ trụ, trí tuệ nhân tạo.',
    toneExample: '"Hệ thống lá chắn năng lượng chỉ còn 12%, chuẩn bị nhảy không gian."',
  },
  {
    name: 'Bi kịch',
    badge: 'Sâu lắng',
    summary: 'Trầm buồn, giàu chiều sâu tâm lý, nhấn mạnh sự mất mát và nội tâm nhân vật.',
    toneExample: '"Lời hứa năm ấy, rốt cuộc chỉ còn lại tro tàn."',
  },
  {
    name: 'Kinh dị',
    badge: 'U ám',
    summary: 'Lạnh lẽo, rùng rợn, giữ nhịp căng thẳng và cảm giác bất an của cảnh game.',
    toneExample: '"Đừng ngoái đầu lại. Có thứ gì đó đang đứng sau cánh cửa."',
  },
  {
    name: '18+ Lãng mạn / Gần gũi',
    badge: '18+ Nhẹ',
    summary: 'Tình cảm, táo bạo vừa phải, giữ nét quyến rũ cho Visual Novel / Dating Sim 18+.',
    toneExample: 'Giữ đúng sắc thái thân mật và xưng hô quyến rũ theo bối cảnh.',
  },
  {
    name: '18+ Trần trụi / Gai góc',
    badge: '18+ Mạnh',
    summary: 'Thẳng thắn, bụi bặm, giữ nguyên ngôn từ mạnh và bạo liệt của kịch bản gốc.',
    toneExample: 'Không né tránh từ ngữ nhạy cảm hay thoại đường phố nặng đô.',
  },
  {
    name: 'Tùy chỉnh',
    badge: 'Tự thiết lập',
    summary: 'Tự nhập quy tắc giọng văn, cách xưng hô và lưu ý riêng ngay cho dự án này.',
    toneExample: 'Áp dụng trực tiếp theo ghi chú phong cách bạn nhập bên dưới.',
  },
];

export type AIProviderInfo = {
  id: AIProvider;
  name: string;
  company: string;
  description: string;
  models: string[];
  defaultModel: string;
};

export const AI_PROVIDERS: AIProviderInfo[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    company: 'OpenAI',
    description: 'Dịch thoại tự nhiên, xử lý tốt tiếng lóng và giữ định dạng thẻ biến ổn định.',
    models: ['GPT-4o', 'GPT-4o mini', 'GPT-4.1'],
    defaultModel: 'GPT-4o',
  },
  {
    id: 'gemini',
    name: 'Gemini AI',
    company: 'Google',
    description: 'Ngữ cảnh dài, bám sát Bảng thuật ngữ và chuyển giọng văn đa phong cách mượt mà.',
    models: ['Gemini 2.5 Flash', 'Gemini 2.5 Pro', 'Gemini 3 Flash'],
    defaultModel: 'Gemini 2.5 Flash',
  },
];

export const PLATFORM_GUIDES: Record<
  GamePlatform,
  {
    label: string;
    installHint: string;
    safetyNote: string;
  }
> = {
  Steam: {
    label: 'Steam',
    installHint:
      'Ưu tiên chép bản Việt hóa theo dạng thư mục mod/patch tách rời để hạn chế đụng file gốc.',
    safetyNote:
      'Nếu Steam cập nhật game hoặc bạn bấm "Verify integrity of game files", file Việt hóa có thể bị ghi đè — hãy sao lưu trước.',
  },
  'Epic Games': {
    label: 'Epic Games',
    installHint:
      'Cài trực tiếp vào thư mục cài đặt game của Epic Games Launcher; hỗ trợ gỡ bỏ sạch khi cần.',
    safetyNote:
      'Chức năng Verify của Epic sẽ khôi phục file gốc nếu phát hiện file bị sửa đổi, nên luôn giữ một bản sao lưu.',
  },
  'Xbox / PC Game Pass': {
    label: 'Xbox / PC Game Pass',
    installHint:
      'Chỉ hỗ trợ tốt khi game được cài vào thư mục mở quyền chỉnh sửa (thường là C:\\XboxGames hoặc thư mục tùy chọn).',
    safetyNote:
      'Game cài trong thư mục hệ thống WindowsApps bị khóa quyền ghi; hãy kiểm tra quyền truy cập thư mục trước khi cài bản dịch.',
  },
  'Bản rời (DRM-Free)': {
    label: 'Bản rời (DRM-Free)',
    installHint:
      'Toàn quyền đọc/ghi vào thư mục game (GOG, itch.io, bản độc lập) mà không bị launcher tự kiểm tra ghi đè.',
    safetyNote:
      'Vẫn nên tạo bản sao lưu gốc trước khi cài để dễ dàng quay về tiếng Anh/gốc khi cần.',
  },
};

export function inferPlatformFromPath(gamePath: string): GamePlatform {
  const lower = gamePath.toLowerCase();
  if (lower.includes('steamapps') || lower.includes('\\steam\\') || lower.includes('/steam/')) {
    return 'Steam';
  }
  if (lower.includes('epic games') || lower.includes('epicgames')) {
    return 'Epic Games';
  }
  if (
    lower.includes('xboxgames') ||
    lower.includes('modifiablewindowsapps') ||
    lower.includes('windowsapps')
  ) {
    return 'Xbox / PC Game Pass';
  }
  return 'Bản rời (DRM-Free)';
}
