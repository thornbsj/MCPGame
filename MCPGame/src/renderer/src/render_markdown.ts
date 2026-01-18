import MarkdownIt from 'markdown-it'

// 创建 markdown-it 实例
const md = new MarkdownIt({
  html: false, // 禁用 HTML 标签
  linkify: true, // 自动识别链接
  typographer: true, // 优化排版
  breaks: true // 将 \n 转换为 <br>
})

// 自定义渲染规则（可选）

export default md
