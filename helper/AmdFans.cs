using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

// The AMD driver supplies ADLX. Slot numbers follow the public SDK's C vtables
// (ISystem.h, IGPUTuning.h, IGPUManualFanTuning.h and IPerformanceMonitoring.h).
public sealed class AmdFans : IDisposable
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("kernel32.dll")]
    private static extern bool FreeLibrary(IntPtr module);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Version(out ulong version);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Initialize(ulong version, out IntPtr system);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Terminate();
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int Action(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate uint Size(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GetPtr(IntPtr self, out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GetInt(IntPtr self, out int value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GetDouble(IntPtr self, out double value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GetByte(IntPtr self, out byte value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GpuSupported(IntPtr self, IntPtr gpu, out byte value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GpuObject(IntPtr self, IntPtr gpu, out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall, CharSet = CharSet.Unicode)]
    private delegate int Query(IntPtr self, [MarshalAs(UnmanagedType.LPWStr)] string iid, out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int Item(IntPtr self, uint index, out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int SetInt(IntPtr self, int value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int SetByte(IntPtr self, byte value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int SetList(IntPtr self, IntPtr states);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int Validate(IntPtr self, IntPtr states, out int invalidIndex);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GetRange(IntPtr self, out Range speed);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int GetRanges(IntPtr self, out Range speed, out Range temperature);

    [StructLayout(LayoutKind.Sequential)]
    internal struct Range
    {
        internal int Min, Max, Step;
        internal int Snap(double value)
        {
            int step = Math.Max(1, Step);
            double bounded = Math.Max(Min, Math.Min(Max, value));
            return Math.Min(Max, Min + (int)Math.Round((bounded - Min) / step) * step);
        }
    }

    private static T Bind<T>(IntPtr address) where T : class
    {
        return (T)(object)Marshal.GetDelegateForFunctionPointer(address, typeof(T));
    }

    private static T Method<T>(IntPtr self, int slot) where T : class
    {
        return Bind<T>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(self), slot * IntPtr.Size));
    }

    private static bool Ok(int status) { return status >= 0 && status <= 2; }
    private static void Check(int status, string operation)
    {
        if (!Ok(status)) throw new InvalidOperationException(operation + " (AMD ADLX " + status + ")");
    }

    private static void Release(IntPtr value)
    {
        if (value != IntPtr.Zero) Method<Action>(value, 1)(value);
    }

    private IntPtr module, system, performance;
    public readonly List<Fan> Devices = new List<Fan>();

    public AmdFans()
    {
        string dll = Path.Combine(Environment.SystemDirectory, Environment.Is64BitProcess ? "amdadlx64.dll" : "amdadlx32.dll");
        if (!File.Exists(dll)) return;
        module = LoadLibraryEx(dll, IntPtr.Zero, 0x00000800); // LOAD_LIBRARY_SEARCH_SYSTEM32
        if (module == IntPtr.Zero) throw new InvalidOperationException("Chargement du pilote AMD ADLX impossible");

        IntPtr tuning = IntPtr.Zero, list = IntPtr.Zero;
        try
        {
            ulong version;
            Check(Bind<Version>(GetProcAddress(module, "ADLXQueryFullVersion"))(out version), "Version du pilote AMD");
            Check(Bind<Initialize>(GetProcAddress(module, "ADLXInitialize"))(version, out system), "Initialisation du pilote AMD");
            Check(Method<GetPtr>(system, 1)(system, out list), "Inventaire des GPU AMD");
            Check(Method<GetPtr>(system, 8)(system, out tuning), "Acces au reglage des GPU AMD");
            Method<GetPtr>(system, 9)(system, out performance);
            uint count = Method<Size>(list, 3)(list);
            for (uint i = 0; i < count; i++)
            {
                IntPtr gpu = IntPtr.Zero, generic = IntPtr.Zero, control = IntPtr.Zero;
                try
                {
                    byte supported;
                    if (!Ok(Method<Item>(list, 11)(list, i, out gpu)) || gpu == IntPtr.Zero ||
                        !Ok(Method<GpuSupported>(tuning, 10)(tuning, gpu, out supported)) || supported == 0 ||
                        !Ok(Method<GpuObject>(tuning, 16)(tuning, gpu, out generic)) || generic == IntPtr.Zero ||
                        !Ok(Method<Query>(generic, 2)(generic, "IADLXManualFanTuning", out control)) || control == IntPtr.Zero)
                        continue;

                    Fan fan = new Fan(gpu, control, performance);
                    if (!fan.Available) continue;
                    Devices.Add(fan);
                    gpu = control = IntPtr.Zero;
                }
                finally { Release(control); Release(generic); Release(gpu); }
            }
        }
        catch
        {
            Release(list);
            Release(tuning);
            list = tuning = IntPtr.Zero;
            Dispose();
            throw;
        }
        finally { Release(list); Release(tuning); }
    }

    public void Dispose()
    {
        Exception error = null;
        foreach (Fan fan in Devices)
        {
            try { fan.Close(); }
            catch (Exception e) { error = e; }
        }
        Devices.Clear();
        Release(performance);
        performance = IntPtr.Zero;
        if (system != IntPtr.Zero) Bind<Terminate>(GetProcAddress(module, "ADLXTerminate"))();
        system = IntPtr.Zero;
        if (module != IntPtr.Zero) FreeLibrary(module);
        module = IntPtr.Zero;
        if (error != null) throw error;
    }

    public sealed class Fan
    {
        private readonly IntPtr gpu, control, performance;
        private readonly Range speed;
        private readonly bool targetRpm, zeroSupported;
        private IntPtr originalCurve;
        private bool curveChanged, targetChanged;
        private int? originalTarget;
        private byte? originalZero;
        public readonly string Id, Name, PnpId;
        public readonly bool Available;
        public bool CanStop { get { return zeroSupported; } }
        public int MinPercent { get { return targetRpm ? (int)Math.Ceiling(100.0 * speed.Min / speed.Max) : speed.Min; } }
        public int? Percent { get; private set; }
        public int? Rpm { get; private set; }
        public double? Temperature { get; private set; }
        public double? Hotspot { get; private set; }

        internal Fan(IntPtr gpu, IntPtr control, IntPtr performance)
        {
            this.gpu = gpu;
            this.control = control;
            this.performance = performance;
            IntPtr name;
            int id;
            if (!Ok(Method<GetPtr>(gpu, 7)(gpu, out name)) || name == IntPtr.Zero ||
                !Ok(Method<GetInt>(gpu, 18)(gpu, out id))) return;
            Name = Marshal.PtrToStringAnsi(name);
            Id = "/adlx/" + id + "/" + Name.Replace('/', '-') + "/control/0";
            IntPtr pnp;
            if (Ok(Method<GetPtr>(gpu, 9)(gpu, out pnp)) && pnp != IntPtr.Zero) PnpId = Marshal.PtrToStringAnsi(pnp);

            byte supported;
            Range range, temperature;
            targetRpm = Ok(Method<GetByte>(control, 18)(control, out supported)) && supported != 0 &&
                Ok(Method<GetRange>(control, 19)(control, out range)) && range.Min >= 0 && range.Max > range.Min;
            if (targetRpm) Method<GetRange>(control, 19)(control, out speed);
            else if (!Ok(Method<GetRanges>(control, 3)(control, out speed, out temperature)) ||
                speed.Min < 0 || speed.Max <= speed.Min || speed.Max > 100) return;
            zeroSupported = Ok(Method<GetByte>(control, 8)(control, out supported)) && supported != 0;
            Available = true;
        }

        public void Update()
        {
            Rpm = null;
            Temperature = Hotspot = null;
            IntPtr metrics;
            if (performance == IntPtr.Zero ||
                !Ok(Method<GpuObject>(performance, 18)(performance, gpu, out metrics)) || metrics == IntPtr.Zero) return;
            try
            {
                int rpm;
                double temp;
                if (Ok(Method<GetInt>(metrics, 11)(metrics, out rpm)) && rpm >= 0) Rpm = rpm;
                if (Ok(Method<GetDouble>(metrics, 7)(metrics, out temp)) && temp > 0 && temp < 150) Temperature = temp;
                if (Ok(Method<GetDouble>(metrics, 8)(metrics, out temp)) && temp > 0 && temp < 150) Hotspot = temp;
            }
            finally { Release(metrics); }
        }

        public void SetSpeed(int percent)
        {
            if (!Available || percent < 0 || percent > 100) throw new ArgumentOutOfRangeException("percent");
            if (zeroSupported && !originalZero.HasValue)
            {
                byte zero;
                Check(Method<GetByte>(control, 9)(control, out zero), Name + " : lecture du mode Zero RPM");
                originalZero = zero;
            }
            int applied = speed.Snap(targetRpm ? speed.Max * percent / 100.0 : percent);
            try
            {
                if (targetRpm)
                {
                    if (!originalTarget.HasValue)
                    {
                        int target;
                        Check(Method<GetInt>(control, 20)(control, out target), Name + " : lecture de la vitesse pilote");
                        originalTarget = target;
                    }
                    Check(Method<SetInt>(control, 21)(control, applied), Name + " : vitesse GPU");
                    targetChanged = true;
                }
                else SetCurve(applied);

                if (zeroSupported)
                {
                    byte current;
                    byte desired = percent == 0 ? (byte)1 : (byte)0;
                    Check(Method<GetByte>(control, 9)(control, out current), Name + " : lecture du mode Zero RPM");
                    if (current != desired) Check(Method<SetByte>(control, 10)(control, desired), Name + " : mode Zero RPM");
                }
                Percent = percent == 0 && zeroSupported ? 0 : targetRpm ? (int)Math.Round(100.0 * applied / speed.Max) : applied;
            }
            catch
            {
                Restore();
                throw;
            }
        }

        private void SetCurve(int applied)
        {
            if (originalCurve == IntPtr.Zero)
                Check(Method<GetPtr>(control, 4)(control, out originalCurve), Name + " : lecture de la courbe pilote");
            IntPtr states = PrepareCurve(applied);
            try
            {
                Check(Method<SetList>(control, 7)(control, states), Name + " : courbe GPU");
                curveChanged = true;
            }
            finally { Release(states); }
        }

        private IntPtr PrepareCurve(int applied)
        {
            IntPtr states;
            Check(Method<GetPtr>(control, 4)(control, out states), Name + " : lecture de la courbe GPU");
            try
            {
                uint count = Method<Size>(states, 3)(states);
                if (count == 0) throw new InvalidOperationException(Name + " : courbe GPU vide");
                for (uint i = 0; i < count; i++)
                {
                    IntPtr state;
                    Check(Method<Item>(states, 11)(states, i, out state), Name + " : point de courbe GPU");
                    // Flat curve: every point carries the requested speed. A higher last point makes the
                    // driver ramp the fan up by itself as the GPU (hot spot) warms up, ignoring the app's curve.
                    // Thermal protection is done by the app (safety at 100 %) and by the driver's own throttling.
                    int point = applied;
                    try { Check(Method<SetInt>(state, 4)(state, point), Name + " : vitesse du point de courbe GPU"); }
                    finally { Release(state); }
                }
                int invalid;
                Check(Method<Validate>(control, 6)(control, states, out invalid), Name + " : validation de la courbe GPU");
                return states;
            }
            catch { Release(states); throw; }
        }

        public void Restore()
        {
            // Restore the fan settings captured before control, including a custom driver curve.
            // ResetToFactory would also reset unrelated GPU tuning.
            int result = 0;
            if (originalCurve != IntPtr.Zero)
            {
                if (curveChanged) result = Method<SetList>(control, 7)(control, originalCurve);
                if (Ok(result)) { Release(originalCurve); originalCurve = IntPtr.Zero; curveChanged = false; }
            }
            if (originalTarget.HasValue)
            {
                int status = targetChanged ? Method<SetInt>(control, 21)(control, originalTarget.Value) : 0;
                if (Ok(status)) { originalTarget = null; targetChanged = false; } else result = status;
            }
            if (originalZero.HasValue)
            {
                byte current;
                int status = Method<GetByte>(control, 9)(control, out current);
                if (Ok(status) && current != originalZero.Value) status = Method<SetByte>(control, 10)(control, originalZero.Value);
                if (Ok(status)) originalZero = null; else result = status;
            }
            Check(result, Name + " : restauration de la ventilation AMD");
            Percent = null;
        }

        internal void Close()
        {
            try { Restore(); }
            finally { Release(originalCurve); Release(control); Release(gpu); }
        }
    }
}
