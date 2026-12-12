package com.omp.idebridge

import com.intellij.diff.DiffContentFactory
import com.intellij.diff.DiffManager
import com.intellij.diff.requests.SimpleDiffRequest
import com.intellij.diff.util.DiffUserDataKeys
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.WindowWrapper
import com.intellij.openapi.ui.WindowWrapperBuilder
import com.intellij.openapi.util.Disposer
import com.intellij.ui.components.JBTabbedPane
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.FlowLayout
import javax.swing.JButton
import javax.swing.JLabel
import javax.swing.JPanel

/**
 * Manages a single reusable nonmodal Diff Review window per project.
 *
 * Grouping multiple post-edit diffs into tabs inside one window avoids window
 * storms on multi-file refactors and guarantees proper Disposer cleanup when
 * tabs or windows are closed. All public methods MUST be called on the EDT.
 */
internal class DiffReviewCoordinator(private val parentDisposable: Disposable) : Disposable {

    private val log = Logger.getInstance(DiffReviewCoordinator::class.java)
    private val windows = LinkedHashMap<Project, ProjectReviewWindow>()

    fun showDiff(
        project: Project,
        path: String,
        oldText: String,
        newText: String,
        oldExists: Boolean,
        newExists: Boolean,
        tabName: String?,
    ) {
        val window = windows.getOrPut(project) {
            ProjectReviewWindow(project, parentDisposable) {
                windows.remove(project)
            }
        }
        window.addOrReplaceTab(path, oldText, newText, oldExists, newExists, tabName)
    }

    fun closeProject(project: Project) {
        windows.remove(project)?.close()
    }

    override fun dispose() {
        val active = windows.values.toList()
        windows.clear()
        for (window in active) {
            window.close()
        }
    }

    private inner class ProjectReviewWindow(
        private val project: Project,
        parent: Disposable,
        private val onClosed: () -> Unit,
    ) {
        private val tabs = JBTabbedPane()
        private val entries = LinkedHashMap<String, TabEntry>()
        private val wrapper: WindowWrapper
        private var closed = false

        init {
            val root = JPanel(BorderLayout())
            root.preferredSize = JBUI.size(1040, 680)
            root.add(tabs, BorderLayout.CENTER)
            wrapper = WindowWrapperBuilder(WindowWrapper.Mode.NON_MODAL, root)
                .setProject(project)
                .setTitle("OMP Diff Review")
                .setOnCloseHandler {
                    cleanup()
                    true
                }
                .build()
            Disposer.register(parent, wrapper)
            Disposer.register(wrapper, Disposable { cleanup() })
        }

        fun addOrReplaceTab(
            path: String,
            oldText: String,
            newText: String,
            oldExists: Boolean,
            newExists: Boolean,
            tabName: String?,
        ) {
            if (closed || project.isDisposed) return

            // Replace any existing review tab for the same path so the latest snapshot wins.
            entries.remove(path)?.let { existing ->
                val idx = tabs.indexOfComponent(existing.panel)
                if (idx >= 0) tabs.removeTabAt(idx)
                Disposer.dispose(existing.disposable)
            }

            val fileName = path.substringAfterLast('/')
            val title = tabName ?: "OMP: $fileName"
            val fileType = FileTypeManager.getInstance().getFileTypeByFileName(fileName)
            val factory = DiffContentFactory.getInstance()

            // Snapshots are immutable in-memory documents so missing/deleted files render cleanly.
            val request = SimpleDiffRequest(
                title,
                factory.create(project, oldText, fileType),
                factory.create(project, newText, fileType),
                "Before OMP - $path",
                "After OMP - $path",
            )
            request.putUserData(DiffUserDataKeys.FORCE_READ_ONLY, true)

            val tabDisposable = Disposer.newDisposable("OmpDiffTab:$fileName")
            Disposer.register(wrapper, tabDisposable)

            val diffPanel = DiffManager.getInstance().createRequestPanel(project, tabDisposable, null)
            diffPanel.setRequest(request)

            val tabRoot = JPanel(BorderLayout())
            tabRoot.add(diffPanel.component, BorderLayout.CENTER)

            val status = JLabel()
            val accept = JButton("Accept")
            val refuse = JButton("Refuse")
            accept.preferredSize = JBUI.size(96, 36)
            refuse.preferredSize = JBUI.size(96, 36)

            val entry = TabEntry(path, tabRoot, tabDisposable)
            entries[path] = entry

            accept.addActionListener { closeTab(path) }
            refuse.addActionListener {
                accept.isEnabled = false
                refuse.isEnabled = false
                status.text = "Checking file state…"
                val application = ApplicationManager.getApplication()
                val adapter = ProjectAdapter.getInstance(project)
                application.executeOnPooledThread {
                    var outcome: RefuseOutcome? = null
                    var failure: Exception? = null
                    try {
                        outcome = adapter.refuseDiff(path, oldText, newText, oldExists, newExists)
                    } catch (error: Exception) {
                        failure = error
                        log.warn("OMP IDE Bridge: failed to refuse diff for $path", error)
                    }
                    application.invokeLater({
                        if (closed || entries[path] !== entry) return@invokeLater
                        accept.isEnabled = true
                        refuse.isEnabled = true
                        when {
                            failure != null -> status.text = "Cannot restore file. Check file permissions."
                            outcome == RefuseOutcome.RESTORED -> closeTab(path)
                            outcome == RefuseOutcome.UNSAVED_EDITOR ->
                                status.text = "Not reverted: the editor has unsaved changes."
                            outcome == RefuseOutcome.MODIFIED_ON_DISK ->
                                status.text = "Not reverted: the file on disk has changed since OMP edited it."
                            else -> status.text = "Not reverted: project is closing."
                        }
                    }, ModalityState.defaultModalityState())
                }
            }

            val buttons = JPanel(FlowLayout(FlowLayout.RIGHT, 8, 0))
            buttons.add(refuse)
            buttons.add(accept)

            val footer = JPanel(BorderLayout(8, 0))
            footer.border = JBUI.Borders.empty(8)
            footer.add(status, BorderLayout.CENTER)
            footer.add(buttons, BorderLayout.EAST)
            tabRoot.add(footer, BorderLayout.SOUTH)

            tabs.addTab(fileName, null, tabRoot, path)
            tabs.selectedComponent = tabRoot
            updateWindowTitle()
            wrapper.show()
        }

        private fun closeTab(path: String) {
            val entry = entries.remove(path) ?: return
            val idx = tabs.indexOfComponent(entry.panel)
            if (idx >= 0) tabs.removeTabAt(idx)
            Disposer.dispose(entry.disposable)
            if (entries.isEmpty()) {
                close()
            } else {
                updateWindowTitle()
            }
        }

        private fun updateWindowTitle() {
            val count = entries.size
            wrapper.setTitle(
                if (count <= 1) "OMP Diff Review" else "OMP Diff Review ($count files)",
            )
        }

        fun close() {
            if (closed) return
            cleanup()
            wrapper.close()
        }

        private fun cleanup() {
            if (closed) return
            closed = true
            val remaining = entries.values.toList()
            entries.clear()
            for (entry in remaining) {
                Disposer.dispose(entry.disposable)
            }
            onClosed()
        }
    }

    private data class TabEntry(
        val path: String,
        val panel: JPanel,
        val disposable: Disposable,
    )
}
