export type ProxyOnValue = 'true' | 'false';

export const PROXYSCRAPE_API_URL =
  'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=text';

export const PROXYSCRAPE_REFERENCE_URL =
  'https://proxyscrape.com/free-proxy-list?utm_source=chatgpt.com';

export const FREE_PROXY_WARNING = {
  title: 'CẢNH BÁO VỀ PROXY MIỄN PHÍ',
  message:
    'ProxyScrape cung cấp danh sách proxy công khai miễn phí. Proxy có thể mất kết nối, chậm, bị chặn hoặc thay đổi bất cứ lúc nào. Bên vận hành proxy có thể ghi lại hoặc can thiệp traffic. Không sử dụng proxy công khai cho thông tin đăng nhập, mật khẩu, cookie, token hoặc dữ liệu nhạy cảm. Không cam kết tính riêng tư hay bảo mật tuyệt đối.',
  publicNote:
    'Lưu ý: Proxy miễn phí từ ProxyScrape chạy như lớp Fake IP (định tuyến qua proxy trên đường truyền máy chủ), là proxy công khai/dùng chung — không phải Dedicated Private IP độc quyền.',
} as const;

export const HOST_EXPOSURE_WARNING = {
  title: 'WARNING — PUBLIC HOST IP EXPOSURE',
  statusLabel: 'IP Mode: Direct Host Egress',
  message:
    'Proxy đang bị tắt. Máy ảo hiện sử dụng kết nối Internet trực tiếp qua Host Egress. Các website và dịch vụ bên ngoài có thể nhìn thấy Public IP của máy chủ. Địa chỉ IP này không phải IP riêng của VM. Không sử dụng chế độ này nếu nhà cung cấp hosting cấm hoặc hạn chế việc sử dụng kết nối trực tiếp theo cách này.',
} as const;
