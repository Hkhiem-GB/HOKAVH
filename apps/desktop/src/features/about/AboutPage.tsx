import { useEffect, useState } from 'react';
import { Badge, Button, Card, PageHeader } from '../../components/ui';

type AboutPageProps = {
  onNavigate: (page: string) => void;
};

const WORKFLOW_STEPS = [
  {
    step: '1. Thêm game vào Thư viện',
    detail: 'Chọn thư mục game (Steam, Epic, Xbox hoặc bản rời) để HOKAVH tự nhận diện engine.',
  },
  {
    step: '2. Tạo Dự án & Chọn phong cách',
    detail: 'Chọn phong cách dịch (Tự nhiên, Hài hước, Cổ điển, 18+...) phù hợp với chất game.',
  },
  {
    step: '3. Trích xuất & Cố định thuật ngữ',
    detail: 'Tách câu thoại ra khỏi game và lưu tên riêng vào Bảng thuật ngữ để dịch nhất quán.',
  },
  {
    step: '4. Biên tập & Kiểm tra phông chữ',
    detail: 'Dịch từng dòng trong Trình biên tập, kiểm tra đủ dấu tiếng Việt ở Quản lý phông chữ.',
  },
  {
    step: '5. Đóng gói & Sao lưu an toàn',
    detail: 'Soát lỗi thẻ code, sao lưu tệp gốc rồi cài bản Việt hóa vào game.',
  },
];

export default function AboutPage({ onNavigate }: AboutPageProps) {
  const [appVersion, setAppVersion] = useState('1.2.1');

  useEffect(() => {
    let active = true;
    window.hokavh
      ?.getAppVersion()
      .then((version) => {
        if (active && version) setAppVersion(version);
      })
      .catch(() => {
        // Giữ phiên bản mặc định khi xem trên trình duyệt
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="HỆ THỐNG · THÔNG TIN"
        title="Giới thiệu HOKAVH"
        description="Bộ công cụ hỗ trợ Việt hóa game ngoại theo nhiều phong cách dịch, an toàn cho cả game bản quyền."
        actions={
          <Button variant="primary" onClick={() => onNavigate('Thư viện game')}>
            Bắt đầu thêm game
          </Button>
        }
      />

      <div className="workspace-grid-sidebar">
        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Hướng dẫn nhanh quy trình Việt hóa 5 bước</h3>
              <p>Dễ theo dõi ngay cả khi bạn mới lần đầu tự Việt hóa game.</p>
            </div>
          </div>

          <div className="workspace-checklist">
            {WORKFLOW_STEPS.map((item) => (
              <div key={item.step} className="workspace-check-item" style={{ cursor: 'default' }}>
                <div>
                  <strong>{item.step}</strong>
                  <p>{item.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Thông tin ứng dụng</h3>
              <p>Phát triển bởi HokaDev</p>
            </div>
            <Badge variant="danger">v{appVersion}</Badge>
          </div>

          <div className="workspace-checklist">
            <div className="workspace-check-item" style={{ cursor: 'default' }}>
              <div>
                <strong>Game Engine đang nhận diện</strong>
                <p>Ren’Py · RPG Maker · Godot · Unity · Unreal Engine</p>
              </div>
            </div>

            <div className="workspace-check-item" style={{ cursor: 'default' }}>
              <div>
                <strong>Nền tảng game hướng tới</strong>
                <p>Steam · Epic Games · Xbox / PC Game Pass · Bản rời (DRM-Free)</p>
              </div>
            </div>

            <div className="workspace-check-item" style={{ cursor: 'default' }}>
              <div>
                <strong>Điểm nổi bật</strong>
                <p>
                  Hỗ trợ 9 phong cách dịch thuật, Bảng thuật ngữ đồng nhất, kiểm tra font tiếng
                  Việt và sao lưu tệp gốc trước khi cài.
                </p>
              </div>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
