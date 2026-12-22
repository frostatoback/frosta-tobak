import { render } from 'preact'
import './styles.css'
import { App, Guard } from './ui/app.tsx'

render(<Guard><App /></Guard>, document.getElementById('app')!)
