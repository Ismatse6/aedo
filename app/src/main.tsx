import '@fontsource-variable/commissioner/full.css';
import '@fontsource-variable/literata/opsz.css';
import '@fontsource-variable/literata/opsz-italic.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Guard } from './ui/Guard';
import { setupPwa } from './ui/pwa';

createRoot(document.getElementById('root')!).render(<Guard><App /></Guard>);
setupPwa();
