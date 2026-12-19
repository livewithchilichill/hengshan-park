import { useState } from 'react';
import '../../../assets/fonts/orbit-fonts.css';
import { createRoot } from 'react-dom/client';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { PublicPost } from '@lwcc/contracts';
import { CommunityFeed } from '../Feed';
import '../../../styles.css';
import '../community.css';
import './masonry.css';

function image(width: number, height: number, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#dbe5d2"/><circle cx="${width * .7}" cy="${height * .35}" r="${Math.min(width, height) * .24}" fill="#0b59ad"/><path d="M0 ${height * .8} Q${width * .45} ${height * .3} ${width} ${height * .8} V${height} H0" fill="#4d6553"/><text x="24" y="48" fill="#283b31" font-family="sans-serif" font-size="24">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function card(index: number): PublicPost {
  const dimensions = [[800, 1100], [1100, 650], [800, 800], [800, 1450]] as const;
  const [width, height] = dimensions[index % dimensions.length];
  const withMedia = index % 3 !== 1;
  return {
    id: `layout-fixture-${index}`, performanceId: 'layout-fixture-only', cityId: 'layout-city-only', author: { id: 'layout-test-author', displayName: `布局测试作者 ${index + 1}` },
    body: `人工布局样本 ${index + 1}，用于检查不同卡片高度和可复制正文。\n${'这段文字用于测量换行、长短正文及瀑布流位置。'.repeat((index * 3) % 8 + 1)}`,
    cover: index % 3 === 1 ? {
      schemaVersion: 1, template: index % 2 ? 'moon-note' : 'tour-ticket', templateVersion: 1, fontVersion: 1,
      palette: index % 2 ? 'cream-moss' : 'chili-rust', title: `布局样本 ${index + 1}`, subtitle: '文字封面 · 不是实际投稿',
      align: index % 2 ? 'start' : 'center', aspect: index % 2 ? '4:5' : '1:1', seed: `layout-cover-${index}`,
    } : null,
    attachments: withMedia ? [{ id: `layout-image-${index}`, kind: 'image', previewUrl: image(width, height, `TEST ${index + 1} / ${width} x ${height}`), width, height, alt: `人工 SVG 测试图 ${index + 1}` }] : [],
    publishedAt: new Date(Date.UTC(2020, 0, 1, 0, 30 - index)).toISOString(), revision: 1, commentCount: 0,
  };
}

function MasonryFixture() {
  const [posts, setPosts] = useState<PublicPost[]>(() => Array.from({ length: 9 }, (_, index) => card(index)));
  const [width, setWidth] = useState(920);
  return <main className="app-shell community-fixture-shell">
    <header className="community-fixture-header">
      <h1>布局测试样本，非真实公演帖子</h1>
    <p>仅此独立 HTML 加载人工样本。使用真实 CommunityFeed，图片全部为本地生成的 SVG data URI，不调用笔记 API。</p>
      <div className="community-fixture-controls" role="group" aria-label="布局测试控制">
        {[360, 620, 920].map((value) => <button key={value} type="button" aria-pressed={width === value} onClick={() => setWidth(value)}>{value}px 容器</button>)}
        <button type="button" onClick={() => setPosts((previous) => [...previous, ...Array.from({ length: 3 }, (_, offset) => card(previous.length + offset))])}>增补三张测试卡片</button>
        <button type="button" onClick={() => setPosts((previous) => previous.map((post, index) => index === 0 ? { ...post, body: `${post.body}\n${'追加测量文字，检查阅读锚点。'.repeat(10)}` } : post))}>增加首卡正文高度</button>
      </div>
      <p role="status">当前容器上限 {width}px，{posts.length} 张人工卡片。可滚动到中段，再增补卡片或改变宽度检查阅读锚点。</p>
    </header>
    <div className="community-dock community-fixture-dock" style={{ width }}>
      <div className="community-viewport" tabIndex={0} aria-label="瀑布流测试阅读区">
        <CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: posts, nextCursor: null, snapshotAt: '2020-01-01T00:30:00Z' }} />
      </div>
    </div>
  </main>;
}

createRoot(document.getElementById('root')!).render(<MasonryFixture />);
