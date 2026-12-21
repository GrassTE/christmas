/** Must mirror server/src/tracking.ts CARRIERS (Kuaidi100 `com` codes). */
export const TRACKING_CARRIERS = [
  { code: 'shunfeng', name: '顺丰速运' },
  { code: 'zhongtong', name: '中通快递' },
  { code: 'yuantong', name: '圆通速递' },
  { code: 'shentong', name: '申通快递' },
  { code: 'yunda', name: '韵达快递' },
  { code: 'jd', name: '京东物流' },
  { code: 'ems', name: 'EMS' },
  { code: 'youzhengguonei', name: '邮政快递包裹' },
  { code: 'jtexpress', name: '极兔速递' },
  { code: 'debangwuliu', name: '德邦快递' },
  { code: 'other', name: '其他 / 不确定' },
] as const;

export type TrackingCarrierCode = (typeof TRACKING_CARRIERS)[number]['code'];

export interface TrackingFormValues {
  carrierCode: string;
  trackingNumber: string;
}

export type TrackingFormErrors = Partial<Record<keyof TrackingFormValues, string>>;

export function normalizeTrackingNumber(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

export function validateTrackingForm(values: TrackingFormValues): TrackingFormErrors {
  const errors: TrackingFormErrors = {};
  if (!TRACKING_CARRIERS.some((carrier) => carrier.code === values.carrierCode)) {
    errors.carrierCode = '请选择快递公司。';
  }
  const normalized = normalizeTrackingNumber(values.trackingNumber);
  if (!/^[A-Za-z0-9-]{6,40}$/.test(normalized)) {
    errors.trackingNumber = '请输入 6–40 位字母、数字或连字符的快递单号。';
  }
  return errors;
}

export function hasTrackingErrors(errors: TrackingFormErrors): boolean {
  return Boolean(errors.carrierCode || errors.trackingNumber);
}

export function carrierName(code: string): string {
  return TRACKING_CARRIERS.find((carrier) => carrier.code === code)?.name ?? code;
}
