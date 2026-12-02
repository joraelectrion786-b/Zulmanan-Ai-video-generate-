import type { SectionId } from './types';

export type UILanguage = 'en' | 'ur';

export const TRANSLATIONS: Record<
  UILanguage,
  {
    brand: string;
    nav: Record<SectionId, string>;
    freeMode: string;
    proMode: string;
    newVideo: string;
    generate: string;
    exportMp4: string;
    download: string;
    saveProject: string;
    cancel: string;
    retry: string;
    deleteLabel: string;
    renameLabel: string;
    animateImage: string;
    systemHealth: string;
    languageLabel: string;
  }
> = {
  en: {
    brand: 'AI Cinema Studio',
    nav: {
      home: 'Home',
      dialogue: 'Dialogue Video',
      create: 'Create Video',
      'music-video': 'Music Video',
      images: 'Image Generator',
      story: 'Story Generator',
      script: 'Script Generator',
      voice: 'AI Voice Studio',
      'my-voice': 'MY VOICE',
      music: 'Audio & Music Studio',
      editor: 'Video Editor',
      projects: 'My Projects',
      library: 'My Video Collection',
      'export-center': 'Export Center',
      models: 'AI Models',
      settings: 'Settings',
    },
    freeMode: 'Free Mode',
    proMode: 'Professional Mode',
    newVideo: 'New Video',
    generate: 'Generate',
    exportMp4: 'Export MP4',
    download: 'Download',
    saveProject: 'Save Project',
    cancel: 'Cancel',
    retry: 'Retry',
    deleteLabel: 'Delete',
    renameLabel: 'Rename',
    animateImage: 'Animate This Image',
    systemHealth: 'System Health',
    languageLabel: 'Interface Language',
  },
  ur: {
    brand: 'AI سینما اسٹوڈیو',
    nav: {
      home: 'ہوم',
      dialogue: 'ڈائیلاگ ویڈیو',
      create: 'ویڈیو بنائیں',
      'music-video': 'میوزک ویڈیو',
      images: 'امیج جنریٹر',
      story: 'اسٹوری جنریٹر',
      script: 'اسکرپٹ جنریٹر',
      voice: 'AI وائس اسٹوڈیو',
      'my-voice': 'میری آواز (MY VOICE)',
      music: 'آڈیو اور میوزک اسٹوڈیو',
      editor: 'ویڈیو ایڈیٹر',
      projects: 'میرے پروجیکٹس',
      library: 'میری ویڈیو کلیکشن',
      'export-center': 'ایکسپورٹ سینٹر',
      models: 'AI ماڈلز',
      settings: 'سیٹنگز',
    },
    freeMode: 'فری موڈ',
    proMode: 'پروفیشنل موڈ',
    newVideo: 'نئی ویڈیو',
    generate: 'تیار کریں',
    exportMp4: 'MP4 ایکسپورٹ',
    download: 'ڈاؤن لوڈ',
    saveProject: 'پروجیکٹ محفوظ کریں',
    cancel: 'منسوخ کریں',
    retry: 'دوبارہ کوشش',
    deleteLabel: 'حذف کریں',
    renameLabel: 'نام تبدیل کریں',
    animateImage: 'اس تصویر کو اینیمیٹ کریں',
    systemHealth: 'سسٹم ہیلتھ',
    languageLabel: 'انٹرفیس زبان',
  },
};
