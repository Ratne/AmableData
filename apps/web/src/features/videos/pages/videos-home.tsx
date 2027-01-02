import { usePageChrome } from '@amable/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useI18n } from '../../../i18n';
import { useVideos } from '../api/hooks';
import { GalleriesTab } from '../components/galleries-tab';
import { LibraryTab } from '../components/library-tab';
import { SettingsTab } from '../components/settings-tab';
import { TemplatesTab } from '../components/templates-tab';
import { TrashTab } from '../components/trash-tab';
import { homeTabSearch, type VideosHomeTab } from '../routes';

const TABS: Readonly<Record<VideosHomeTab, () => React.ReactNode>> = {
  videos: LibraryTab,
  galleries: GalleriesTab,
  templates: TemplatesTab,
  settings: SettingsTab,
  trash: TrashTab,
};

export function VideosHomePage() {
  const { t } = useI18n();
  const { slug } = useVideos();
  const navigate = useNavigate();
  const tab: VideosHomeTab = homeTabSearch(useSearch({ strict: false })).tab ?? 'videos';
  usePageChrome({
    title: t('nav.videos'),
    tabs: (Object.keys(TABS) as VideosHomeTab[]).map((value) => ({
      value,
      label: t(`videos.home.${value}`),
    })),
    tab,
    onTabChange: (value) =>
      void navigate({
        to: '/t/$tenant/videos',
        params: { tenant: slug },
        search: homeTabSearch({ tab: value }),
      }),
  });
  const Tab = TABS[tab];
  return <Tab />;
}
