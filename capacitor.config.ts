import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'vn.tienky.sound',
  appName: 'Tiền Kỳ Sound',
  webDir: 'dist',
  plugins: {
    LocalNotifications: { smallIcon: 'ic_stat_tks', iconColor: '#FFB000' },
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
