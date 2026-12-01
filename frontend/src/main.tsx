import React from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from 'react-router-dom';
import { Provider } from 'react-redux';
import { Alert, Box, CssBaseline } from '@mui/material';
import App from './App';
import { API_PREFIX } from './config/constants';
import { useInterface } from './interface/InterfaceProvider';
import InterfaceRoot from './interface/InterfaceRoot';
import store from './store';
import { PersistGate } from 'redux-persist/integration/react';
import { persistor } from './store';

// 导入路由配置和工具函数
import {
  LoadingFallback,
  ErrorBoundary,
  appRouteElements,
} from './routes';


import './index.css';
// 导入highlight.js样式用于代码高亮
import 'highlight.js/styles/github.css';

function AppLoadError() {
  const { text } = useInterface();
  return <Box sx={{ p: 3 }}>
    <Alert severity="error">{text('页面加载失败，请刷新页面后重试。', 'This page could not load. Refresh and try again.')}</Alert>
  </Box>;
}

console.log('🚀 开始启动医疗助手应用...');
console.log('🔧 调试: 检查是否到达了主文件入口');

// 等待DOM加载完成
const startApp = () => {
  console.log('📋 DOM已准备好，开始渲染应用...');

  const rootElement = document.getElementById('root');
  if (!rootElement) {
    console.error('❌ 未找到根元素');
    return;
  }

  console.log('✅ 找到root元素，开始渲染React应用');

  const router = createBrowserRouter(createRoutesFromElements(
    <Route element={<App />} errorElement={<AppLoadError />}>
      {appRouteElements}
    </Route>,
  ), { basename: API_PREFIX || undefined });

  const ApplicationRoot = () => (
    <Provider store={store}>
      <PersistGate loading={<LoadingFallback />} persistor={persistor}>
        <InterfaceRoot>
          <CssBaseline />
          <ErrorBoundary fallback={<AppLoadError />}>
            <RouterProvider router={router} />
          </ErrorBoundary>
        </InterfaceRoot>
      </PersistGate>
    </Provider>
  );

  try {
    // 渲染应用
    const root = ReactDOM.createRoot(rootElement);
    root.render(
      <React.StrictMode>
        <ApplicationRoot />
      </React.StrictMode>
    );
    console.log('✅ 医疗助手应用渲染完成');
    console.log('🔧 调试: React应用已成功挂载到DOM');
  } catch (error) {
    console.error('❌ 应用渲染失败:', error);
  }
};

// 确保DOM加载完成后再启动应用
if (document.readyState === 'loading') {
  console.log('⏳ 等待DOM加载完成...');
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  console.log('✅ DOM已经加载完成');
  startApp();
}
