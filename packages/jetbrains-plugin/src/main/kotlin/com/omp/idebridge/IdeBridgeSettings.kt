package com.omp.idebridge

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.options.Configurable
import com.intellij.ui.components.JBCheckBox
import com.intellij.util.ui.FormBuilder
import javax.swing.JComponent
import javax.swing.JPanel

/**
 * Persistent application-level settings for the OMP IDE Bridge plugin.
 */
@Service(Service.Level.APP)
@State(name = "OmpIdeBridgeSettings", storages = [Storage("ompIdeBridge.xml")])
class IdeBridgeSettings : PersistentStateComponent<IdeBridgeSettings.State> {

    data class State(
        var autoDiffReviewEnabled: Boolean = true,
    )

    private var state = State()

    var autoDiffReviewEnabled: Boolean
        get() = state.autoDiffReviewEnabled
        set(value) {
            state.autoDiffReviewEnabled = value
        }

    override fun getState(): State = state

    override fun loadState(state: State) {
        this.state = state
    }

    companion object {
        fun getInstance(): IdeBridgeSettings =
            ApplicationManager.getApplication().getService(IdeBridgeSettings::class.java)
    }
}

/**
 * Settings UI under Settings | Tools | OMP IDE Bridge.
 */
class IdeBridgeConfigurable : Configurable {

    private var autoDiffCheckBox: JBCheckBox? = null
    private var panel: JPanel? = null

    override fun getDisplayName(): String = "OMP IDE Bridge"

    override fun createComponent(): JComponent {
        val checkBox = JBCheckBox(
            "Automatically open Diff Window after OMP edits",
            IdeBridgeSettings.getInstance().autoDiffReviewEnabled,
        )
        autoDiffCheckBox = checkBox
        val built = FormBuilder.createFormBuilder()
            .addComponent(checkBox)
            .addComponentFillVertically(JPanel(), 0)
            .panel
        panel = built
        return built
    }

    override fun isModified(): Boolean =
        autoDiffCheckBox?.isSelected != IdeBridgeSettings.getInstance().autoDiffReviewEnabled

    override fun apply() {
        autoDiffCheckBox?.let {
            IdeBridgeSettings.getInstance().autoDiffReviewEnabled = it.isSelected
        }
    }

    override fun reset() {
        autoDiffCheckBox?.isSelected = IdeBridgeSettings.getInstance().autoDiffReviewEnabled
    }

    override fun disposeUIResources() {
        autoDiffCheckBox = null
        panel = null
    }
}
